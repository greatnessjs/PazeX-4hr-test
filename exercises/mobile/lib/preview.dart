import 'dart:convert';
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
    });
    feed.subscriptions++;
    feed.updates.stream.listen((value) async {
      final image = await feed.marker(value);
      if (mounted) {
        setState(() {
          marker = image;
          sequence = value;
        });
      }
    });
  }

  @override
  void dispose() {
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
        : AnimatedBuilder(
            animation: pulse,
            builder: (context, _) {
              FrameLedger.instance.routeParses++;
              final route =
                  (jsonDecode(feed.routeJson) as Map<String, dynamic>);
              final points = (route['points'] as List)
                  .map(
                    (p) => Offset(
                      (p[0] as num).toDouble(),
                      (p[1] as num).toDouble(),
                    ),
                  )
                  .toList();
              return Column(
                children: [
                  Expanded(
                    child: ClipRect(
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          Transform.scale(
                            scale: zoom,
                            child: const NativeMap(),
                          ),
                          Transform.scale(
                            scale: zoom,
                            child: Opacity(
                              opacity: .92,
                              child: CustomPaint(
                                painter: RoutePainter(
                                  points,
                                  marker,
                                  feed.progress(sequence),
                                  pulse.value,
                                ),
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
                                filter: ui.ImageFilter.blur(
                                  sigmaX: 18,
                                  sigmaY: 18,
                                ),
                                child: Container(
                                  padding: const EdgeInsets.all(18),
                                  color: Colors.white.withValues(alpha: .7),
                                  child: Row(
                                    children: [
                                      Transform.rotate(
                                        angle: pulse.value * 2 * pi,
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
                                  onPressed: () => setState(
                                    () => zoom = min(1.8, zoom + .2),
                                  ),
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
              );
            },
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

class RoutePainter extends CustomPainter {
  RoutePainter(this.points, this.marker, this.progress, this.pulse);
  final List<Offset> points;
  final ui.Image? marker;
  final double progress;
  final double pulse;
  @override
  void paint(Canvas canvas, Size size) {
    if (points.isEmpty) return;
    Offset project(Offset point) =>
        Offset(point.dx * size.width, point.dy * size.height);
    final path = Path()
      ..moveTo(project(points.first).dx, project(points.first).dy);
    for (final point in points.skip(1)) {
      final p = project(point);
      path.lineTo(p.dx, p.dy);
    }
    canvas.saveLayer(Offset.zero & size, Paint());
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
    final current = project(points[(progress * (points.length - 1)).floor()]);
    canvas.drawCircle(
      current,
      18 + pulse * 16,
      Paint()
        ..color = const Color(0xff195d55).withValues(alpha: .2 * (1 - pulse)),
    );
    if (marker != null) {
      canvas.drawImageRect(
        marker!,
        Rect.fromLTWH(
          0,
          0,
          marker!.width.toDouble(),
          marker!.height.toDouble(),
        ),
        Rect.fromCenter(center: current, width: 40, height: 40),
        Paint(),
      );
    }
    for (final point in [points.first, points.last]) {
      canvas.drawCircle(project(point), 8, Paint()..color = Colors.deepOrange);
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(covariant RoutePainter oldDelegate) => true;
}
