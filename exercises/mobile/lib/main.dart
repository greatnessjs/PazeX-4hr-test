import 'package:flutter/material.dart';
import 'diagnostics.dart';
import 'preview.dart';
import 'trip_controls.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  FrameLedger.instance.start();
  runApp(const PreviewApp());
}

class PreviewApp extends StatelessWidget {
  const PreviewApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    title: 'Courier preview',
    theme: ThemeData(
      colorSchemeSeed: const Color(0xff195d55),
      useMaterial3: true,
    ),
    home: const JobsScreen(),
  );
}

class JobsScreen extends StatelessWidget {
  const JobsScreen({super.key});
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Dispatch desk')),
    body: Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          FilledButton.icon(
            key: const Key('open-preview'),
            icon: const Icon(Icons.route),
            label: const Text('Preview delivery'),
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute<void>(builder: (_) => const DeliveryPreview()),
            ),
          ),
          const SizedBox(height: 16),
          OutlinedButton(
            key: const Key('trip-controls'),
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute<void>(builder: (_) => const TripControls()),
            ),
            child: const Text('Trip controls'),
          ),
        ],
      ),
    ),
  );
}
