import 'dart:async';
import 'dart:math';
import 'dart:ui' as ui;
import 'package:flutter/services.dart';

class RouteFeed {
  RouteFeed._() {
    Timer.periodic(const Duration(seconds: 1), (_) {
      sequence++;
      updates.add(sequence);
    });
  }
  static final instance = RouteFeed._();
  final updates = StreamController<int>.broadcast();
  int sequence = 0;
  int subscriptions = 0;
  String routeJson = '';
  final List<ui.Image> markerFrames = [];

  Future<void> load() async {
    routeJson = await rootBundle.loadString('assets/route.json');
  }

  Future<ui.Image> marker(int sequence) async {
    final bytes = await rootBundle.load('assets/courier.png');
    final codec = await ui.instantiateImageCodec(bytes.buffer.asUint8List());
    final frame = await codec.getNextFrame();
    markerFrames.add(frame.image);
    codec.dispose();
    return frame.image;
  }

  double progress(int sequence) => (sequence % 180) / 179;
  double eta(int sequence) => max(1, 18 - sequence / 20);
}
