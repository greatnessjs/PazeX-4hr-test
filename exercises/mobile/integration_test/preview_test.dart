import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:courier_preview/main.dart' as app;

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  testWidgets('preview, updates, and repeated navigation', (tester) async {
    app.main();
    await tester.pumpAndSettle();
    for (var visit = 0; visit < 3; visit++) {
      await tester.tap(find.byKey(const Key('open-preview')));
      await tester.pump(const Duration(seconds: 2));
      for (var second = 0; second < 10; second++) {
        await tester.pump(const Duration(seconds: 1));
      }
      expect(find.text('Delivery preview'), findsOneWidget);
      await tester.pageBack();
      await tester.pump(const Duration(milliseconds: 500));
    }
  });
}
