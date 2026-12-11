import 'dart:convert';
import 'dart:math';
import 'package:flutter/scheduler.dart';

class FrameLedger {
  static final instance = FrameLedger();
  final List<FrameTiming> _frames = [];
  int routeParses = 0;
  void start() => SchedulerBinding.instance.addTimingsCallback((frames) {
    _frames.addAll(frames);
    if (_frames.length > 2400) _frames.removeRange(0, _frames.length - 2400);
  });
  void reset() {
    _frames.clear();
    routeParses = 0;
  }

  Map<String, Object> snapshot({
    required int markers,
    required int subscriptions,
  }) {
    double percentile(List<int> values, double fraction) {
      if (values.isEmpty) return 0;
      values.sort();
      return values[min(
            values.length - 1,
            (values.length * fraction).ceil() - 1,
          )] /
          1000;
    }

    final builds = _frames.map((f) => f.buildDuration.inMicroseconds).toList();
    final rasters = _frames
        .map((f) => f.rasterDuration.inMicroseconds)
        .toList();
    return {
      'frames': _frames.length,
      'uiP95Ms': percentile(builds, .95),
      'rasterP95Ms': percentile(rasters, .95),
      'over16_67Ms': _frames
          .where(
            (f) =>
                max(
                  f.buildDuration.inMicroseconds,
                  f.rasterDuration.inMicroseconds,
                ) >
                16667,
          )
          .length,
      'routeParses': routeParses,
      'retainedMarkerImages': markers,
      'feedSubscriptions': subscriptions,
    };
  }

  void report({required int markers, required int subscriptions}) {
    // ignore: avoid_print
    print(
      'PREVIEW_METRICS ${jsonEncode(snapshot(markers: markers, subscriptions: subscriptions))}',
    );
  }
}
