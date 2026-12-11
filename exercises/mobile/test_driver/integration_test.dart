// Host-side driver for `flutter drive --profile`. Writes the raw report and a frame-timing
// summary of the traced visits to build/profile/<label>/.
import 'dart:convert';
import 'dart:io';
import 'package:flutter_driver/flutter_driver.dart' as driver;
import 'package:integration_test/integration_test_driver.dart';

Future<void> main() {
  final label = Platform.environment['PROFILE_LABEL'] ?? 'run';
  final dir = Directory('build/profile/$label')..createSync(recursive: true);
  return integrationDriver(
    responseDataCallback: (data) async {
      if (data == null) return;
      final timeline = data.remove('timeline');
      File('${dir.path}/report.json')
          .writeAsStringSync(const JsonEncoder.withIndent('  ').convert(data));
      if (timeline != null) {
        final summary = driver.TimelineSummary.summarize(
          driver.Timeline.fromJson(timeline as Map<String, dynamic>),
        );
        await summary.writeTimelineToFile(
          'visits',
          destinationDirectory: dir.path,
          pretty: true,
          includeSummary: true,
        );
      }
    },
  );
}
