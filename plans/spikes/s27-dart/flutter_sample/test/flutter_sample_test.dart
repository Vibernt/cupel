import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_sample/flutter_sample.dart';

void main() {
  testWidgets('tapping counts', (tester) async {
    await tester.pumpWidget(const Counter());
    expect(find.text('count 0'), findsOneWidget);
    await tester.tap(find.byType(GestureDetector));
    await tester.pump();
    expect(find.text('count 2'), findsOneWidget);
  });
  test('doubles', () {
    expect(double(4), 8);
  });
}
