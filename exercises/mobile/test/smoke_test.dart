import 'dart:convert';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:courier_preview/main.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  testWidgets('the dispatch desk exposes the delivery preview', (tester) async {
    await tester.pumpWidget(const PreviewApp());
    expect(find.text('Preview delivery'), findsOneWidget);
  });
  test('route fixture has endpoints and normalized coordinates', () async {
    final route = jsonDecode(await rootBundle.loadString('assets/route.json'));
    final points = route['points'] as List;
    expect(points.length, greaterThan(1000));
    for (final point in points) {
      expect(point[0], inInclusiveRange(0, 1));
      expect(point[1], inInclusiveRange(0, 1));
    }
  });
}
