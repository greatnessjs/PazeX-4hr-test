// Fixed profiling workload: warmup, then ten 15-second preview visits with a return to the desk
// between them. Uses only APIs present in both the starter and the fixed app, so the same file
// measures before and after. Run in profile mode through tool/profile_visits.sh.
import 'dart:math';
import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:courier_preview/diagnostics.dart';
import 'package:courier_preview/feed.dart';
import 'package:courier_preview/main.dart' as app;

const visits = 10;
const visitSeconds = 15;

void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  // Frames are produced by the engine at the display's vsync, as in the normal app,
  // rather than only when the test pumps.
  binding.framePolicy = LiveTestWidgetsFlutterBindingFramePolicy.fullyLive;

  testWidgets('ten 15-second preview visits', (tester) async {
    app.main();
    await tester.pumpAndSettle();
    Future<void> wait(Duration d) => Future<void>.delayed(d);

    Future<void> visit(Duration length) async {
      await tester.tap(find.byKey(const Key('open-preview')));
      await tester.pump();
      await wait(length);
      await tester.pageBack();
      await tester.pump();
      await wait(const Duration(seconds: 1)); // back on the desk
    }

    // Warmup visit (shader compilation, asset first load), excluded from the results.
    await visit(const Duration(seconds: 5));
    FrameLedger.instance.reset();

    final feed = RouteFeed.instance;
    final perVisit = <Map<String, Object>>[];
    // Every engine frame during the measured visits (build = UI thread, raster = raster thread).
    final frames = <FrameTiming>[];
    void collect(List<FrameTiming> t) => frames.addAll(t);
    SchedulerBinding.instance.addTimingsCallback(collect);
    {
      for (var i = 0; i < visits; i++) {
        FrameLedger.instance.reset();
        await visit(const Duration(seconds: visitSeconds));
        final snapshot = FrameLedger.instance.snapshot(
          markers: feed.markerFrames.length,
          subscriptions: feed.subscriptions,
        );
        perVisit.add({'visit': i + 1, ...snapshot});
        // ignore: avoid_print
        print('PREVIEW_VISIT ${i + 1} $snapshot');
      }
    }
    SchedulerBinding.instance.removeTimingsCallback(collect);

    // Settle on the desk, then check background feed work has stopped growing.
    final before = feed.sequence;
    await wait(const Duration(seconds: 5));
    binding.reportData = {
      ...?binding.reportData,
      'frames': {
        'count': frames.length,
        'buildMs': distribution(frames.map((f) => f.buildDuration)),
        'rasterMs': distribution(frames.map((f) => f.rasterDuration)),
        'totalSpanMs': distribution(frames.map((f) => f.totalSpan)),
      },
      'perVisit': perVisit,
      'afterSettle': {
        'feedSubscriptions': feed.subscriptions,
        'retainedMarkerImages': feed.markerFrames.length,
        'feedTicksWhileIdle5s': feed.sequence - before,
      },
    };
  });
}

/// Percentiles plus counts over common budgets (60/90/120 Hz), in milliseconds.
Map<String, Object> distribution(Iterable<Duration> durations) {
  final ms = durations.map((d) => d.inMicroseconds / 1000).toList()..sort();
  if (ms.isEmpty) return {'n': 0};
  double p(double q) => ms[min(ms.length - 1, (ms.length * q).ceil() - 1)];
  int over(double budget) => ms.where((v) => v > budget).length;
  return {
    'n': ms.length,
    'p50': p(.50),
    'p90': p(.90),
    'p95': p(.95),
    'p99': p(.99),
    'max': ms.last,
    'over8_33': over(8.33),
    'over11_11': over(11.11),
    'over16_67': over(16.67),
    'over33_33': over(33.33),
  };
}
