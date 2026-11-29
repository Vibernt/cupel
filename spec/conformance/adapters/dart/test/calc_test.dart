import 'package:sample/calc.dart';
import 'package:sample/src/config.dart';
import 'package:test/test.dart';

void main() {
  late Config config;
  setUpAll(() {
    config = Config.load();
  });

  test('adds', () {
    expect(add(2, 3), 5);
  }, tags: ['critical']);

  group('clamp', () {
    for (final x in [-5, 5, 50]) {
      test('keeps $x in range', () {
        final y = clamp(x, 0, 10);
        expect(y >= 0 && y <= 10, isTrue);
      });
    }
  });

  group('text', () {
    test('shouts', () {
      expect(shout('hi'), 'HI!');
      expect(config.name, 'default');
    });
    test('is even (wrong on purpose)', () {
      expect(isEven(3), isTrue);
    });
    test('later', () {}, skip: 'not written yet');
  });
}
