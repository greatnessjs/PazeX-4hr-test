# Setup before starting the four-hour timer

Use Node **22.13 or later within Node 22**, and **Flutter 3.35.4 / Dart 3.9.2**. Check the actual version printed by each executable. `.fvmrc` records the Flutter version; use your preferred SDK manager. Android/iOS toolchains and initial SDK downloads are setup work, outside the timer.

## API

```
cd exercises/lifecycle
cp .env.example .env
node --version
npm test
npm start
```

There are no Node dependencies. API: `127.0.0.1:4610`; local provider: `127.0.0.1:4611`. All accounts and the signing secret are invented fixtures. `WORKERS=4 npm start` tests the other supported configuration. Stop the service before changing worker count or resetting the fixture.

The initial `npm test` is a smoke suite. Passing it does not establish correctness. `npm run reproduce -- <cancel-accept|rematch|market|pay>` prints the supplied support-ticket observations. Restart before each reproduction scenario.

## Flutter app

```
cd exercises/mobile
flutter --version
flutter pub get
flutter analyze
flutter test
flutter run --profile -d <android-device-id>
```

Use an exclusively available emulator/device, not one being used by another task. For local Android access while the API runs on your host:

```
adb -s <android-device-id> reverse tcp:4610 tcp:4610
```

The app's default API base is `http://127.0.0.1:4610`. Override with `--dart-define=TRIP_API=http://<local-host>:<port>` when necessary. Do not point it at a production API. An iOS simulator can use the default loopback URL. A physical device may need your host's local address and local signing configuration; do not include signing identities or credentials in the submission.

Open **Trip controls** to run request/accept/start/complete/pay against the API. Open the preview during a started trip. The independent **Preview delivery** button lets you profile without the API or repeat the workload quickly. The standalone preview is not proof that a server-side trip succeeded.

The generated map and image are bundled. This does not require GPS, a Google Maps key, a real bank card, a user account or any production data. The local HTTP settings are provided for the demo.

## Real-process trip runner

From the repository root:

```
node qa/trips.cjs --workers=2 --output=trip-results-2.json
node qa/trips.cjs --workers=4 --output=trip-results.json
```

The runner launches the actual API workers and provider on temporary loopback ports and a temporary database, sends HTTP requests through the complete lifecycle, reads participant notifications, and compares charges/earnings/tips. It stops its own processes. It does not touch the manually running service or substitute mocked dispatch/payment functions. Some checks intentionally fail on the starter. Include the JSON and add your own regressions where the supplied checks are insufficient.

For app navigation without remote timeline collection:

```
cd exercises/mobile
flutter test integration_test/preview_test.dart -d <device-id>
# With the local API running and adb reverse configured:
flutter test integration_test/trip_controls_test.dart -d <device-id>
# After fixing the API, also require payment confirmation in that journey:
flutter test integration_test/trip_controls_test.dart -d <device-id> --dart-define=CHECK_PAYMENT=true
```

The profile comparison should use the normal app and the same workload before and after. A debug integration pass is functional evidence, not a device performance benchmark. The report button writes `PREVIEW_METRICS` to the device log; inspect these alongside independent memory and presentation evidence.
