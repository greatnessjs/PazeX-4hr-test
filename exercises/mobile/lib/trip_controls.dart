import 'dart:convert';
import 'dart:io';
import 'package:flutter/material.dart';
import 'preview.dart';

/// Local QA controls: both fixture roles are available on one device.
/// The backend, not this screen, authorizes and records every transition.
class TripControls extends StatefulWidget {
  const TripControls({super.key});
  @override
  State<TripControls> createState() => _TripControlsState();
}

class _TripControlsState extends State<TripControls> {
  static const base = String.fromEnvironment(
    'TRIP_API',
    defaultValue: 'http://127.0.0.1:4610',
  );
  static const tokens = {
    'r1': 'rider-amara',
    'r2': 'rider-bayo',
    'r3': 'rider-chidi',
    'r4': 'rider-dami',
    'd1': 'driver-efe',
    'd2': 'driver-funmi',
    'd3': 'driver-gbenga',
    'd4': 'driver-halima',
    'd5': 'driver-ike',
    'd6': 'driver-jide',
    'd7': 'driver-kemi',
    'd8': 'driver-lola',
  };

  /// Fixture rider ids (used for API tokens) and their display labels.
  static const riders = {
    'r1': 'Amara',
    'r2': 'Bayo',
    'r3': 'Chidi',
    'r4': 'Dami',
  };

  /// Provider card fixtures (sent to the API as-is) and their display labels.
  static const cards = {
    'tok_ok': 'Card approved',
    'tok_declined': 'Card declined',
    'tok_slow': 'Slow response (approved late)',
    'tok_flaky': 'Provider error, then approved on retry',
  };
  Map<String, dynamic>? trip;
  String rider = 'r1';
  String card = 'tok_ok';
  bool market = false;
  bool busy = false;
  String result = 'Start the local API, then request a trip.';
  final tip = TextEditingController(text: '0');

  @override
  void dispose() {
    tip.dispose();
    super.dispose();
  }

  Future<Map<String, dynamic>> request(
    String user,
    String method,
    String path, [
    Map<String, Object?>? data,
  ]) async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 8);
    try {
      final req = await client.openUrl(method, Uri.parse('$base$path'));
      req.headers.set(
        HttpHeaders.authorizationHeader,
        'Bearer ${tokens[user]}',
      );
      req.headers.contentType = ContentType.json;
      if (data != null) req.write(jsonEncode(data));
      final response = await req.close().timeout(const Duration(seconds: 20));
      final text = await utf8.decoder.bind(response).join();
      if (response.statusCode >= 400) {
        // Keep the status visible even when the error body is not JSON.
        Object? decodedError;
        try {
          decodedError = jsonDecode(text);
        } on FormatException {
          decodedError = null;
        }
        throw HttpException(
          'HTTP ${response.statusCode}: ${decodedError is Map ? decodedError['error'] : text}',
        );
      }
      final decoded = jsonDecode(text);
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException('Expected a JSON object');
      }
      return decoded;
    } finally {
      client.close(force: true);
    }
  }

  Future<void> act(String action) async {
    if (busy) return;
    setState(() => busy = true);
    String message;
    try {
      final id = trip?['id'];
      final driver = trip?['driver_id']?.toString();
      Map<String, dynamic> response;
      if (action == 'request') {
        response = await request(rider, 'POST', '/bookings', {
          'pickup': {'x': market ? 10 : 0, 'y': market ? 10 : 0},
          'category': 'standard',
        });
        trip = response;
      } else if (action == 'refresh') {
        response = await request(rider, 'GET', '/bookings/$id');
        trip = response;
      } else if (action == 'pay') {
        response = await request(rider, 'POST', '/bookings/$id/pay', {
          'card': card,
          'tip': tip.text,
        });
        trip = await request(rider, 'GET', '/bookings/$id');
      } else {
        final user = action == 'cancel' ? rider : driver;
        if (user == null) throw StateError('No assigned driver');
        response = await request(
          user,
          'POST',
          '/bookings/$id/$action',
          action == 'complete' ? {'km': 4.3, 'toll': 0} : null,
        );
        trip = await request(rider, 'GET', '/bookings/$id');
      }
      message = jsonEncode(response);
    } catch (error) {
      message = '$error';
      // A failed command can still have committed state. Fetch rather than invent it.
      if (trip?['id'] != null) {
        try {
          trip = await request(rider, 'GET', '/bookings/${trip!['id']}');
        } catch (_) {
          /* original error remains visible */
        }
      }
    }
    if (mounted) {
      setState(() {
        result = message;
        busy = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final status = trip?['status'];
    final active = [
      'requested',
      'offered',
      'accepted',
      'started',
    ].contains(status);
    Widget button(String label, String action, bool enabled) => FilledButton(
      key: Key('trip-$action'),
      onPressed: busy || !enabled ? null : () => act(action),
      child: Text(label),
    );
    return Scaffold(
      appBar: AppBar(title: const Text('Local trip controls')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const Text('Invented rider and driver accounts · local API'),
          DropdownButtonFormField<String>(
            initialValue: rider,
            decoration: const InputDecoration(labelText: 'Rider'),
            items: riders.entries
                .map(
                  (rider) => DropdownMenuItem(
                    value: rider.key,
                    child: Text(rider.value),
                  ),
                )
                .toList(),
            onChanged: busy || active
                ? null
                : (value) => setState(() {
                    rider = value!;
                    trip = null;
                  }),
          ),
          SwitchListTile(
            title: const Text('Market pickup (10, 10)'),
            value: market,
            onChanged: busy || active
                ? null
                : (value) => setState(() => market = value),
          ),
          const SizedBox(height: 12),
          Text(
            trip == null
                ? 'No local booking'
                : 'Booking #${trip!['id']} · $status\nDriver ${trip!['driver_id'] ?? 'none'}\nReceipt ₦${trip!['fare'] ?? '—'} · Paid ${trip!['paid'] == 1 ? 'yes' : 'no'}',
            key: const Key('trip-state'),
            style: Theme.of(context).textTheme.titleMedium,
          ),
          const SizedBox(height: 16),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              button('Request', 'request', !active),
              button('Refresh', 'refresh', trip != null),
              button('Accept as driver', 'accept', status == 'offered'),
              button('Decline as driver', 'decline', status == 'offered'),
              button('Start', 'start', status == 'accepted'),
              button(
                'Cancel as rider',
                'cancel',
                ['requested', 'offered', 'accepted'].contains(status),
              ),
              FilledButton.tonal(
                key: const Key('trip-preview'),
                onPressed: busy || status != 'started'
                    ? null
                    : () => Navigator.of(context).push(
                        MaterialPageRoute<void>(
                          builder: (_) =>
                              DeliveryPreview(tripId: trip!['id'] as int),
                        ),
                      ),
                child: const Text('Open trip preview'),
              ),
              button('Complete · 4.3 km', 'complete', status == 'started'),
            ],
          ),
          const SizedBox(height: 24),
          DropdownButtonFormField<String>(
            initialValue: card,
            decoration: const InputDecoration(labelText: 'Test card'),
            items: cards.entries
                .map(
                  (card) => DropdownMenuItem(
                    value: card.key,
                    child: Text(card.value),
                  ),
                )
                .toList(),
            onChanged: busy ? null : (value) => setState(() => card = value!),
          ),
          TextField(
            controller: tip,
            keyboardType: const TextInputType.numberWithOptions(decimal: true),
            decoration: const InputDecoration(labelText: 'Tip (naira)'),
          ),
          const SizedBox(height: 12),
          button('Pay as rider / retry', 'pay', status == 'completed'),
          if (busy) const LinearProgressIndicator(),
          const SizedBox(height: 20),
          SelectableText(result, key: const Key('trip-result')),
        ],
      ),
    );
  }
}
