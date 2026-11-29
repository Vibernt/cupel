import 'package:flutter/widgets.dart';

int double(int n) => n * 2;

class Counter extends StatefulWidget {
  const Counter({super.key});
  @override
  State<Counter> createState() => _CounterState();
}

class _CounterState extends State<Counter> {
  int count = 0;
  void increment() {
    setState(() {
      count = double(count + 1);
    });
  }

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: increment,
      child: Text('count $count', textDirection: TextDirection.ltr),
    );
  }
}
