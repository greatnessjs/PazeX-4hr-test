import 'dart:async';
import 'dart:math';
import 'dart:ui' as ui;
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'diagnostics.dart';
import 'feed.dart';

class DeliveryPreview extends StatefulWidget {
  const DeliveryPreview({super.key, this.tripId});
  final int? tripId;
  @override
  State<DeliveryPreview> createState() => _DeliveryPreviewState();
}

class _DeliveryPreviewState extends State<DeliveryPreview>
    with SingleTickerProviderStateMixin {
  final feed = RouteFeed.instance;
  late final AnimationController pulse;
  StreamSubscription<int>? updates;
  ui.Image? marker;
  int sequence = 0;
  bool ready = false;
  double zoom = 1;

  @override
  void initState() {
    super.initState();
    pulse = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1600),
    )..repeat();
    feed.load().then((_) {
      if (mounted) setState(() => ready = true);
    }, onError: (Object error) => debugPrint('route load failed: $error'));
    feed.marker().then((image) {
      if (mounted) setState(() => marker = image);
    }, onError: (Object error) => debugPrint('marker decode failed: $error'));
    feed.subscriptions++;
    updates = feed.updates.stream.listen((value) {
      // Ignore updates after dispose and any update older than the one shown.
      if (!mounted || value <= sequence) return;
      setState(() => sequence = value);
    });
  }

  @override
  void dispose() {
    updates?.cancel();
    updates = null;
    feed.subscriptions--;
    pulse.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(
        widget.tripId == null
            ? 'Delivery preview'
            : 'Delivery preview · #${widget.tripId}',
      ),
      actions: [
        IconButton(
          key: const Key('reset-metrics'),
          tooltip: 'Reset metrics',
          onPressed: FrameLedger.instance.reset,
          icon: const Icon(Icons.restart_alt),
        ),
        IconButton(
          key: const Key('report-metrics'),
          tooltip: 'Report metrics',
          onPressed: () {
            FrameLedger.instance.report(
              markers: feed.markerFrames.length,
              subscriptions: feed.subscriptions,
            );
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(content: Text('Metrics written to device log')),
            );
          },
          icon: const Icon(Icons.analytics_outlined),
        ),
      ],
    ),
    body: !ready
        ? const Center(child: CircularProgressIndicator())
        : Column(
            children: [
              Expanded(
                child: ClipRect(
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      Transform.scale(scale: zoom, child: const NativeMap()),
                      Transform.scale(
                        scale: zoom,
                        child: Opacity(
                          opacity: .92,
                          child: Stack(
                            fit: StackFit.expand,
                            children: [
                              // The route only changes with layout, so it is
                              // painted once and kept in its own layer.
                              RepaintBoundary(
                                child: CustomPaint(
                                  painter: RoutePainter(feed.points),
                                ),
                              ),
                              // The pulse and courier repaint on every
                              // animation tick without rebuilding widgets.
                              RepaintBoundary(
                                child: CustomPaint(
                                  painter: CourierPainter(
                                    feed.points,
                                    marker,
                                    feed.progress(sequence),
                                    pulse,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      Positioned(
                        top: 18,
                        left: 16,
                        right: 16,
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(18),
                          child: BackdropFilter(
                            filter: ui.ImageFilter.blur(sigmaX: 18, sigmaY: 18),
                            child: Container(
                              padding: const EdgeInsets.all(18),
                              color: Colors.white.withValues(alpha: .7),
                              child: Row(
                                children: [
                                  RotationTransition(
                                    turns: pulse,
                                    child: const Icon(
                                      Icons.sync,
                                      color: Color(0xff195d55),
                                    ),
                                  ),
                                  const SizedBox(width: 14),
                                  Expanded(
                                    child: Text(
                                      'Courier approaching\n${feed.eta(sequence).toStringAsFixed(0)} minutes • live',
                                      style: const TextStyle(fontSize: 18),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                      Positioned(
                        right: 16,
                        bottom: 16,
                        child: Column(
                          children: [
                            FloatingActionButton.small(
                              heroTag: 'plus',
                              onPressed: () =>
                                  setState(() => zoom = min(1.8, zoom + .2)),
                              child: const Icon(Icons.add),
                            ),
                            const SizedBox(height: 8),
                            FloatingActionButton.small(
                              heroTag: 'minus',
                              onPressed: () =>
                                  setState(() => zoom = max(1, zoom - .2)),
                              child: const Icon(Icons.remove),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(20),
                child: Row(
                  children: [
                    const Icon(Icons.local_shipping_outlined),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Text('Parcel #101\nPosition update $sequence'),
                    ),
                    FilledButton(
                      onPressed: () => showModalBottomSheet<void>(
                        context: context,
                        builder: (_) => const Padding(
                          padding: EdgeInsets.all(32),
                          child: Text(
                            'Demo courier • collection confirmed\nNo network services are used.',
                          ),
                        ),
                      ),
                      child: const Text('Details'),
                    ),
                  ],
                ),
              ),
            ],
          ),
  );
}

class NativeMap extends StatelessWidget {
  const NativeMap({super.key});
  @override
  Widget build(BuildContext context) {
    if (defaultTargetPlatform == TargetPlatform.android) {
      return const AndroidView(viewType: 'demo/local-map');
    }
    if (defaultTargetPlatform == TargetPlatform.iOS) {
      return const UiKitView(viewType: 'demo/local-map');
    }
    return const ColoredBox(
      color: Color(0xffdce5df),
      child: Center(
        child: Text('Use Android or iOS for native map composition'),
      ),
    );
  }
}

Offset _project(Offset point, Size size) =>
    Offset(point.dx * size.width, point.dy * size.height);

/// The full route line (white casing under the green line).
class RoutePainter extends CustomPainter {
  RoutePainter(this.points);
  final List<Offset> points;
  @override
  void paint(Canvas canvas, Size size) {
    if (points.isEmpty) return;
    final first = _project(points.first, size);
    final path = Path()..moveTo(first.dx, first.dy);
    for (final point in points.skip(1)) {
      final p = _project(point, size);
      path.lineTo(p.dx, p.dy);
    }
    canvas.drawPath(
      path,
      Paint()
        ..color = Colors.white
        ..style = PaintingStyle.stroke
        ..strokeWidth = 12
        ..strokeJoin = StrokeJoin.round,
    );
    canvas.drawPath(
      path,
      Paint()
        ..color = const Color(0xff19766b)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 6
        ..strokeJoin = StrokeJoin.round,
    );
  }

  @override
  bool shouldRepaint(covariant RoutePainter oldDelegate) =>
      !identical(points, oldDelegate.points);
}

/// The pulse, courier marker and route endpoints, drawn above the route.
class CourierPainter extends CustomPainter {
  CourierPainter(this.points, this.marker, this.progress, this.pulse)
    : super(repaint: pulse);
  final List<Offset> points;
  final ui.Image? marker;
  final double progress;
  final Animation<double> pulse;
  @override
  void paint(Canvas canvas, Size size) {
    if (points.isEmpty) return;
    final current = _project(
      points[(progress * (points.length - 1)).floor()],
      size,
    );
    canvas.drawCircle(
      current,
      18 + pulse.value * 16,
      Paint()
        ..color = const Color(
          0xff195d55,
        ).withValues(alpha: .2 * (1 - pulse.value)),
    );
    final image = marker;
    if (image != null) {
      canvas.drawImageRect(
        image,
        Rect.fromLTWH(0, 0, image.width.toDouble(), image.height.toDouble()),
        Rect.fromCenter(center: current, width: 40, height: 40),
        Paint(),
      );
    }
    for (final point in [points.first, points.last]) {
      canvas.drawCircle(
        _project(point, size),
        8,
        Paint()..color = Colors.deepOrange,
      );
    }
  }

  @override
  bool shouldRepaint(covariant CourierPainter oldDelegate) =>
      !identical(points, oldDelegate.points) ||
      marker != oldDelegate.marker ||
      progress != oldDelegate.progress ||
      pulse != oldDelegate.pulse;
}
