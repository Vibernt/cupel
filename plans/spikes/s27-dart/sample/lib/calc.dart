// A small library for the Cupel Dart prototype.
int add(int a, int b) => a + b;

int clamp(int x, int lo, int hi) {
  if (x < lo) {
    return lo;
  }
  if (x > hi) {
    return hi;
  }
  return x;
}

bool isEven(int n) {
  return n % 2 == 0;
}

String shout(String s) {
  final upper = s.toUpperCase();
  return '$upper!';
}

int untested(int n) {
  var total = 0;
  for (var i = 0; i < n; i++) {
    total += i;
  }
  return total;
}
