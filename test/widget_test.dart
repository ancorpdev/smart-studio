
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_studio/main.dart';

void main() {
  testWidgets('SmartStudio app test', (WidgetTester tester) async {
    await tester.pumpWidget(const SmartStudioApp());

    expect(find.text('SMART STUDIO'), findsOneWidget);
  });
}
