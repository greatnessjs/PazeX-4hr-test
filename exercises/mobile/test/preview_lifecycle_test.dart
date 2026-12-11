import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:courier_preview/diagnostics.dart';
import 'package:courier_preview/feed.dart';
import 'package:courier_preview/preview.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('repeated preview visits release the feed and reuse resources', (
    tester,
  ) async {
    // Use the non-native map fallback so the test runs without a platform view.
    debugDefaultTargetPlatformOverride = TargetPlatform.fuchsia;
    final feed = RouteFeed.instance;
    final navigator = GlobalKey<NavigatorState>();
    // Asset loading and image decoding need real async time, so warm the
    // feed's caches outside the fake clock. Visits then reuse them.
    await tester.runAsync(() async {
      await feed.load();
      await feed.marker();
    });
    await tester.pumpWidget(
      MaterialApp(navigatorKey: navigator, home: const SizedBox()),
    );

    for (var visit = 0; visit < 3; visit++) {
      navigator.currentState!.push(
        MaterialPageRoute<void>(builder: (_) => const DeliveryPreview()),
      );
      await tester.pump();
      // Let the cached futures' callbacks (scheduled on the real zone) run.
      await tester.runAsync(() => Future<void>.delayed(Duration.zero));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      expect(feed.subscriptions, 1);
      expect(feed.updates.hasListener, isTrue);

      final before = feed.sequence;
      await tester.pump(const Duration(seconds: 3));
      await tester.pump(); // deliver the last stream event's rebuild
      expect(feed.sequence, greaterThanOrEqualTo(before + 3));
      expect(
        find.textContaining('Position update ${feed.sequence}'),
        findsOneWidget,
      );

      navigator.currentState!.pop();
      await tester.pumpAndSettle();
      expect(find.byType(DeliveryPreview), findsNothing);
      expect(feed.subscriptions, 0, reason: 'visit $visit leaked a listener');
      expect(feed.updates.hasListener, isFalse);

      // With no preview open, the feed timer is stopped.
      final idle = feed.sequence;
      await tester.pump(const Duration(seconds: 3));
      expect(feed.sequence, idle);
    }

    expect(feed.markerFrames.length, 1, reason: 'marker decoded once');
    expect(FrameLedger.instance.routeParses, lessThanOrEqualTo(1));
    debugDefaultTargetPlatformOverride = null;
  });
}
