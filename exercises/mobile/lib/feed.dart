import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:ui' as ui;
import 'package:flutter/services.dart';
import 'diagnostics.dart';

class RouteFeed {
  RouteFeed._() {
    updates = StreamController<int>.broadcast(
      onListen: _startTicking,
      onCancel: _stopTicking,
    );
  }
  static final instance = RouteFeed._();

  /// One-second position updates. The timer only runs while a preview listens.
  late final StreamController<int> updates;
  Timer? _ticker;
  int sequence = 0;

  /// Live preview subscriptions (incremented on subscribe, decremented on dispose).
  int subscriptions = 0;

  String routeJson = '';
  List<ui.Offset> points = const [];
  Future<void>? _loading;

  /// Decoded marker images held by the feed. The marker is decoded once and reused.
  final List<ui.Image> markerFrames = [];
  Future<ui.Image>? _marker;

  void _startTicking() {
    _ticker ??= Timer.periodic(const Duration(seconds: 1), (_) {
      sequence++;
      updates.add(sequence);
    });
  }

  void _stopTicking() {
    _ticker?.cancel();
    _ticker = null;
  }

  /// Loads and parses the route once; later calls reuse the same result.
  Future<void> load() => _loading ??= _loadRoute();

  Future<void> _loadRoute() async {
    try {
      routeJson = await rootBundle.loadString('assets/route.json');
      final route = jsonDecode(routeJson) as Map<String, dynamic>;
      points = List.unmodifiable(
        (route['points'] as List).map(
          (p) => ui.Offset((p[0] as num).toDouble(), (p[1] as num).toDouble()),
        ),
      );
      FrameLedger.instance.routeParses++;
    } catch (_) {
      _loading = null; // allow a later visit to retry
      rethrow;
    }
  }

  /// Decodes the courier marker once; every caller shares the same image.
  Future<ui.Image> marker() => _marker ??= _decodeMarker();

  Future<ui.Image> _decodeMarker() async {
    try {
      final bytes = await rootBundle.load('assets/courier.png');
      final codec = await ui.instantiateImageCodec(bytes.buffer.asUint8List());
      final frame = await codec.getNextFrame();
      codec.dispose();
      markerFrames.add(frame.image);
      return frame.image;
    } catch (_) {
      _marker = null;
      rethrow;
    }
  }

  double progress(int sequence) => (sequence % 180) / 179;
  double eta(int sequence) => max(1, 18 - sequence / 20);
}
