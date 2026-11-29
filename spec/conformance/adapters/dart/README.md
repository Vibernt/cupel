# Dart adapter fixture

A `package:test` package for `cupel collect-dart` (plans/DART.md). `expected.json` was checked by hand against the
source: `clamp`'s three loop rows share one unit titled as written (`keeps $x in range`), each row covers exactly the
branch it takes (`keeps 5` reaches `return x;` on line 11, which the Dart VM's own coverage does not report), the
`setUpAll` work (`Config.load`) is setup, the failing and skipped tests keep their status, and `untested` (23-29) is
coverable and uncovered. Tests copy it, run `dart pub get --offline`, and skip without a Dart SDK.
