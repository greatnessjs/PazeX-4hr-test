import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:courier_preview/main.dart' as app;
import 'package:courier_preview/preview.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  testWidgets(
    'local rider and driver can start, preview and complete an actual API trip',
    (tester) async {
      app.main();
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('trip-controls')));
      await tester.pumpAndSettle();
      Future<void> act(String action, String state) async {
        final button = find.byKey(Key('trip-$action'));
        await tester.ensureVisible(button);
        await tester.tap(button);
        for (var i = 0; i < 100; i++) {
          await tester.pump(const Duration(milliseconds: 100));
          final label =
              tester.widget<Text>(find.byKey(const Key('trip-state'))).data ??
              '';
          if (label.contains('· $state')) return;
        }
        fail(
          'The real API trip did not reach $state: ${tester.widget<SelectableText>(find.byKey(const Key('trip-result'))).data}',
        );
      }

      await act('request', 'offered');
      await act('accept', 'accepted');
      await act('start', 'started');
      final preview = find.byKey(const Key('trip-preview'));
      await tester.ensureVisible(preview);
      await tester.tap(preview);
      await tester.pump(const Duration(seconds: 2));
      expect(find.byType(DeliveryPreview), findsOneWidget);
      await tester.pageBack();
      await tester.pump(const Duration(milliseconds: 500));
      await act('complete', 'completed');
      expect(
        tester.widget<Text>(find.byKey(const Key('trip-state'))).data,
        contains('1034.12'),
      );
      if (const bool.fromEnvironment('CHECK_PAYMENT')) {
        final pay = find.byKey(const Key('trip-pay'));
        await tester.ensureVisible(pay);
        await tester.tap(pay);
        var paid = false;
        for (var i = 0; i < 150; i++) {
          await tester.pump(const Duration(milliseconds: 100));
          final label = find.byKey(const Key('trip-state'));
          if (label.evaluate().isNotEmpty &&
              (tester.widget<Text>(label).data ?? '').contains('Paid yes')) {
            paid = true;
            break;
          }
        }
        expect(paid, isTrue, reason: 'The API did not confirm payment');
      }
    },
  );
}
