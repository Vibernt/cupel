// Cupel's Dart helper. Runs on the project's own Dart SDK with a package config that resolves `analyzer`
// (the project's, or the Flutter SDK's own tools'); Cupel never downloads it.
//
//   dart --packages=<package_config.json> cupel_dart_helper.dart <request.json> <response.json>
//
// The request lists files. For each source file the response holds the probes the collector inserts (SPEC K1 by
// instrumentation, plans/DART.md), the lines each probe owns, and the fault sites; for each test file, the test and
// group calls with their titles as written and their literal tags, and where `main` starts. Offsets are UTF-16 code
// units of the file's text, the same units as JavaScript string indexes. Only insertions are planned: no line moves.
import 'dart:convert';
import 'dart:io';

import 'package:analyzer/dart/analysis/analysis_context_collection.dart';
import 'package:analyzer/dart/analysis/features.dart';
import 'package:analyzer/dart/analysis/results.dart';
import 'package:analyzer/dart/analysis/utilities.dart';
import 'package:analyzer/dart/ast/ast.dart';
import 'package:analyzer/dart/ast/token.dart';
import 'package:analyzer/dart/ast/visitor.dart';
import 'package:analyzer/dart/element/element.dart';
import 'package:analyzer/dart/element/type.dart';
import 'package:analyzer/source/line_info.dart';
import 'package:pub_semver/pub_semver.dart';

const helperVersion = 1;

Future<void> main(List<String> args) async {
  final request = jsonDecode(File(args[0]).readAsStringSync()) as Map<String, dynamic>;
  final response = <String, dynamic>{'version': helperVersion, 'files': <String, dynamic>{}};
  final root = request['root'] as String;
  final resolve = request['resolve'] == true;
  // The package's own language version (pubspec SDK constraint): a newer one rejects older syntax.
  final language = request['languageVersion'] as String?;
  final features = language == null
      ? FeatureSet.latestLanguageVersion()
      : FeatureSet.latestLanguageVersion().restrictToVersion(Version.parse('$language.0'));
  AnalysisContextCollection? collection;
  if (resolve) {
    try {
      collection = AnalysisContextCollection(includedPaths: [root]);
    } catch (e) {
      response['resolveError'] = '$e'.split('\n').first;
    }
  }
  for (final entry in (request['files'] as List).cast<Map<String, dynamic>>()) {
    final path = entry['path'] as String;
    final full = '$root/$path';
    try {
      final content = File(full).readAsStringSync();
      final parsed = parseString(content: content, path: full, featureSet: features, throwIfDiagnostics: false);
      final syntax = parsed.errors.where((e) => e.diagnosticCode.type.name == 'SYNTACTIC_ERROR').toList();
      if (syntax.isNotEmpty) {
        final first = syntax.first;
        final at = parsed.lineInfo.getLocation(first.offset);
        response['files'][path] = {'error': 'Dart cannot parse it: ${first.message} (line ${at.lineNumber})'};
        continue;
      }
      if (entry['role'] == 'test') {
        response['files'][path] = TestFile(parsed.unit, parsed.lineInfo, content).toJson();
      } else {
        CompilationUnit? resolved;
        String? resolveError;
        if (collection != null && entry['resolve'] != false) {
          try {
            final result = await _resolve(collection, full);
            if (result is ResolvedUnitResult) {
              final errors = result.diagnostics.where((d) => d.diagnosticCode.severity.name == 'ERROR').toList();
              if (errors.isEmpty) resolved = result.unit; else resolveError = 'the unmutated file has analysis errors: ${errors.first.message}';
            } else {
              resolveError = 'not resolvable: ${result.runtimeType}';
            }
          } catch (e) {
            resolveError = '$e'.split('\n').first;
          }
        }
        final unit = resolved ?? parsed.unit;
        final source = SourceFile(unit, parsed.lineInfo, content, typed: resolved != null);
        response['files'][path] = {...source.toJson(), if (resolveError != null) 'resolveError': resolveError, 'typed': resolved != null};
      }
    } catch (e, s) {
      response['files'][path] = {'error': 'Cupel\'s Dart helper failed on it: ${'$e'.split('\n').first}', 'stack': '$s'.split('\n').take(4).join(' | ')};
    }
  }
  // Switched builds to check: analysis errors inside each site's replacement (resolved, so types count).
  final checks = (request['check'] as List? ?? const []).cast<Map<String, dynamic>>();
  if (checks.isNotEmpty) {
    final results = <String, dynamic>{};
    final checkRoot = request['checkRoot'] as String;
    final checking = AnalysisContextCollection(includedPaths: [checkRoot]);
    for (final check in checks) {
      final path = '$checkRoot/${check['path']}';
      try {
        final result = await _resolve(checking, path);
        if (result is! ResolvedUnitResult) { results[check['path']] = {'error': 'not resolvable: ${result.runtimeType}'}; continue; }
        results[check['path']] = {
          'errors': [
            for (final d in result.diagnostics)
              if (d.diagnosticCode.severity.name == 'ERROR') {'offset': d.offset, 'length': d.length, 'message': d.message},
          ],
        };
      } catch (e) {
        results[check['path']] = {'error': '$e'.split('\n').first};
      }
    }
    response['checks'] = results;
  }
  File(args[1]).writeAsStringSync(jsonEncode(response));
}

Future<SomeResolvedUnitResult> _resolve(AnalysisContextCollection collection, String path) =>
    collection.contextFor(path).currentSession.getResolvedUnit(path);

int _line(LineInfo info, int offset) => info.getLocation(offset).lineNumber;
int _col(LineInfo info, int offset) => info.getLocation(offset).columnNumber;

/// A probe: where it is inserted, how, and the region of code it stands for.
class Probe {
  Probe(this.id, this.kind, this.start, this.end, this.at, [this.after]);
  final int id;
  final String kind; // block: after `{`; stmt: before a statement; wrap: `{h();` before and `}` after; expr: conditional
  final int start, end; // the region
  final int at; // insertion offset (expr and wrap: start; block: after `{`)
  final int? after; // expr and wrap: the end insertion offset
  final Set<int> lines = {};
  Map<String, dynamic> toJson() => {'id': id, 'kind': kind, 'at': at, if (after != null) 'after': after, 'lines': (lines.toList()..sort())};
}

class SourceFile {
  SourceFile(this.unit, this.info, this.content, {required this.typed}) {
    final collector = _Instrument(this);
    unit.accept(collector);
    _assignLines();
    final sites = _Sites(this);
    unit.accept(sites);
  }
  final CompilationUnit unit;
  final LineInfo info;
  final String content;
  final bool typed;
  final probes = <Probe>[];
  final sites = <Map<String, dynamic>>[];
  final constClasses = <AstNode>{};

  bool get isPart => unit.directives.any((d) => d is PartOfDirective);
  int get importAt => importOffset(unit);

  // Every code token belongs to the innermost probe region that contains it; a line with a non-whitespace character
  // of a token a probe owns is that probe's (K1: string text counts as code, except whitespace).
  void _assignLines() {
    final ordered = [...probes]..sort((a, b) => a.start != b.start ? a.start - b.start : b.end - a.end);
    final stack = <Probe>[];
    var next = 0;
    for (Token? t = unit.beginToken; t != null && !t.isEof; t = t.next) {
      while (next < ordered.length && ordered[next].start <= t.offset) {
        while (stack.isNotEmpty && stack.last.end <= ordered[next].start) stack.removeLast();
        stack.add(ordered[next]);
        next++;
      }
      while (stack.isNotEmpty && stack.last.end <= t.offset) stack.removeLast();
      if (stack.isEmpty) continue;
      final owner = stack.last;
      for (var i = t.offset; i < t.end && i < content.length; i++) {
        final c = content.codeUnitAt(i);
        if (c != 0x20 && c != 0x09 && c != 0x0a && c != 0x0d) owner.lines.add(_line(info, i));
      }
    }
  }

  Map<String, dynamic> toJson() => {
        'part': isPart,
        'importAt': importAt,
        'probes': probes.map((p) => p.toJson()).toList(),
        'sites': sites,
      };
}

/// Where Cupel's import goes, on an existing line so no line moves: after a `library` directive, else after the
/// first import or export (its metadata, such as `@TestOn`, stays first, where test_core reads it), else before the
/// first part directive or declaration, never before a `#!` script tag.
int importOffset(CompilationUnit unit) {
  final directives = unit.directives;
  if (directives.isNotEmpty) {
    final first = directives.first;
    if (first is LibraryDirective || first is ImportDirective || first is ExportDirective) return first.end;
    return first.offset;
  }
  if (unit.declarations.isNotEmpty) return unit.declarations.first.offset;
  final script = unit.scriptTag;
  return script != null ? script.end : unit.beginToken.offset;
}

/// Is this node evaluated at compile time (no call may be inserted, no fault planted)?
bool inConst(AstNode node, Set<AstNode> constClasses) {
  for (AstNode? n = node; n != null; n = n.parent) {
    // A const context is an expression tree: no statement or function body is ever inside one.
    if (n is Statement || n is FunctionBody || n is WhenClause) return false;
    if (n is InstanceCreationExpression && n.isConst) return true;
    if (n is TypedLiteral && n.isConst) return true;
    if (n is RecordLiteral && n.constKeyword != null) return true;
    if (n is Annotation) return true;
    if (n is VariableDeclaration && n.isConst) return true;
    if (n is FormalParameterDefaultClause) return true;
    if (n is FormalParameterList) return true;
    if (n is DartPattern || n is SwitchCase) return true;
    if (n is EnumConstantDeclaration) return true;
    if (n is ConstructorInitializer) {
      final ctor = n.thisOrAncestorOfType<ConstructorDeclaration>();
      if (ctor?.constKeyword != null) return true;
    }
    if (n is FieldDeclaration && !n.isStatic) {
      final owner = n.parent?.thisOrAncestorOfType<CompilationUnitMember>();
      if (owner != null && constClasses.contains(owner)) return true;
    }
  }
  return false;
}

/// Classes, enums and mixins whose instance fields must be constant (a const constructor, or an enum).
Set<AstNode> _constClasses(CompilationUnit unit) {
  final found = <AstNode>{};
  for (final member in unit.declarations) {
    if (member is EnumDeclaration) { found.add(member); continue; }
    var hasConst = false;
    member.accept(_ConstCtorFinder(() => hasConst = true));
    // A primary constructor in the header: `class const Point(...)` or `const class` forms.
    for (Token? t = member.beginToken; t != null && t != member.endToken && t.lexeme != '{'; t = t.next) {
      if (t.lexeme == 'const') hasConst = true;
    }
    if (hasConst) found.add(member);
  }
  return found;
}

class _ConstCtorFinder extends RecursiveAstVisitor<void> {
  _ConstCtorFinder(this.found);
  final void Function() found;
  @override
  void visitConstructorDeclaration(ConstructorDeclaration node) {
    if (node.constKeyword != null) found();
  }
}

class _Instrument extends RecursiveAstVisitor<void> {
  _Instrument(this.file) { file.constClasses.addAll(_constClasses(file.unit)); }
  final SourceFile file;
  int _next = 1;
  Probe _add(String kind, int start, int end, int at, [int? after]) {
    final p = Probe(_next++, kind, start, end, at, after);
    file.probes.add(p);
    return p;
  }

  bool _inBlockList(Statement node) => node.parent is Block || node.parent is SwitchMember;

  @override
  void visitBlock(Block node) {
    if (!inConst(node, file.constClasses)) _add('block', node.leftBracket.offset, node.rightBracket.end, node.leftBracket.end);
    super.visitBlock(node);
  }

  void _statement(Statement node) {
    if (node is Block || inConst(node, file.constClasses)) return;
    if (_inBlockList(node)) {
      _add('stmt', node.offset, node.end, node.offset);
    } else if (node.parent is IfStatement || node.parent is ForStatement || node.parent is WhileStatement ||
        node.parent is DoStatement || node.parent is LabeledStatement) {
      // A lone statement (no braces): wrapped in a block so the probe cannot change what the branch holds.
      if (node.parent is LabeledStatement) return;
      _add('wrap', node.offset, node.end, node.offset, node.end);
    }
  }

  @override
  void visitExpressionFunctionBody(ExpressionFunctionBody node) {
    final e = node.expression;
    if (!inConst(node, file.constClasses)) _add('expr', e.offset, e.end, e.offset, e.end);
    super.visitExpressionFunctionBody(node);
  }

  @override
  void visitVariableDeclaration(VariableDeclaration node) {
    final init = node.initializer;
    // Locals are inside a statement, which has its own probe; top-level and field initializers get one.
    final owner = node.parent?.parent;
    // A literal or a name runs no code (a constant one is not even evaluated at run time): no probe, not coverable.
    final plain = init is BooleanLiteral || init is IntegerLiteral || init is DoubleLiteral || init is SimpleStringLiteral ||
        init is NullLiteral || init is SimpleIdentifier || init is PrefixedIdentifier;
    if (init != null && !plain && (owner is TopLevelVariableDeclaration || owner is FieldDeclaration) && !node.isConst &&
        !inConst(init, file.constClasses)) {
      _add('expr', init.offset, init.end, init.offset, init.end);
    }
    super.visitVariableDeclaration(node);
  }

  @override
  void visitSwitchExpressionCase(SwitchExpressionCase node) {
    final e = node.expression;
    if (!inConst(e, file.constClasses)) _add('expr', e.offset, e.end, e.offset, e.end);
    super.visitSwitchExpressionCase(node);
  }

  // RecursiveAstVisitor's per-type visits do not go through visitNode, so each statement type is listed.
  @override void visitExpressionStatement(ExpressionStatement node) { _statement(node); super.visitExpressionStatement(node); }
  @override void visitReturnStatement(ReturnStatement node) { _statement(node); super.visitReturnStatement(node); }
  @override void visitIfStatement(IfStatement node) { _statement(node); super.visitIfStatement(node); }
  @override void visitForStatement(ForStatement node) { _statement(node); super.visitForStatement(node); }
  @override void visitWhileStatement(WhileStatement node) { _statement(node); super.visitWhileStatement(node); }
  @override void visitDoStatement(DoStatement node) { _statement(node); super.visitDoStatement(node); }
  @override void visitVariableDeclarationStatement(VariableDeclarationStatement node) { _statement(node); super.visitVariableDeclarationStatement(node); }
  @override void visitSwitchStatement(SwitchStatement node) { _statement(node); super.visitSwitchStatement(node); }
  @override void visitTryStatement(TryStatement node) { _statement(node); super.visitTryStatement(node); }
  @override void visitBreakStatement(BreakStatement node) { _statement(node); super.visitBreakStatement(node); }
  @override void visitContinueStatement(ContinueStatement node) { _statement(node); super.visitContinueStatement(node); }
  @override void visitYieldStatement(YieldStatement node) { _statement(node); super.visitYieldStatement(node); }
  @override void visitAssertStatement(AssertStatement node) { _statement(node); super.visitAssertStatement(node); }
  @override void visitFunctionDeclarationStatement(FunctionDeclarationStatement node) { _statement(node); super.visitFunctionDeclarationStatement(node); }
  @override void visitEmptyStatement(EmptyStatement node) { _statement(node); super.visitEmptyStatement(node); }
  @override void visitLabeledStatement(LabeledStatement node) { _statement(node); super.visitLabeledStatement(node); }
  @override void visitPatternVariableDeclarationStatement(PatternVariableDeclarationStatement node) { _statement(node); super.visitPatternVariableDeclarationStatement(node); }
}

/// Does `e` narrow a type (an `is` test or a comparison with null)? Code after it may rely on the narrowing, so a
/// fault that changes or switches it would not compile.
bool _promotes(AstNode e) {
  var found = false;
  e.accept(_PromotionFinder(() => found = true));
  return found;
}

class _PromotionFinder extends RecursiveAstVisitor<void> {
  _PromotionFinder(this.found);
  final void Function() found;
  @override
  void visitIsExpression(IsExpression node) { found(); }
  @override
  void visitBinaryExpression(BinaryExpression node) {
    final op = node.operator.lexeme;
    if ((op == '==' || op == '!=') && (node.leftOperand is NullLiteral || node.rightOperand is NullLiteral)) found();
    super.visitBinaryExpression(node);
  }
  // A local bool may carry a narrowing (`final ok = x is T; if (!ok) return;` narrows x after it).
  @override
  void visitSimpleIdentifier(SimpleIdentifier node) {
    if (node.element is LocalVariableElement && node.staticType?.isDartCoreBool == true) found();
  }
  @override
  void visitFunctionExpression(FunctionExpression node) {}
}

const _cmpFlip = {'==': '!=', '!=': '==', '<': '>=', '>=': '<', '>': '<=', '<=': '>'};
const _boundary = {'<': '<=', '<=': '<', '>': '>=', '>=': '>'};

/// Fault sites, in source order. Each has the span it replaces and how the faulty text is built from its parts, so
/// nested sites can be rendered together in one switched build (plans/DART.md).
class _Sites extends RecursiveAstVisitor<void> {
  _Sites(this.file);
  final SourceFile file;
  bool _skip(AstNode node) => inConst(node, file.constClasses) || node.thisOrAncestorOfType<Annotation>() != null;

  void _site(AstNode node, String operator, Map<String, dynamic> form) {
    final at = file.info.getLocation(node.offset);
    file.sites.add({'line': at.lineNumber, 'col': at.columnNumber, 'start': node.offset, 'end': node.end, 'operator': operator, ...form});
  }

  bool _num(DartType? t) => t != null && (t.isDartCoreInt || t.isDartCoreDouble || t.isDartCoreNum);
  bool _intType(DartType? t) => t != null && t.isDartCoreInt;
  bool _bool(DartType? t) => t != null && t.isDartCoreBool;
  bool _doubleType(DartType? t) => t != null && t.isDartCoreDouble;

  @override
  void visitBinaryExpression(BinaryExpression node) {
    if (!_skip(node)) {
      final op = node.operator.lexeme;
      final l = node.leftOperand.staticType, r = node.rightOperand.staticType;
      final binary = {'kind': 'binary', 'opStart': node.operator.offset, 'opEnd': node.operator.end};
      final numbers = file.typed && _num(l) && _num(r);
      final ints = file.typed && _intType(l) && _intType(r);
      if ((op == '==' || op == '!=') && !_promotes(node)) _site(node, 'cmp-flip', {...binary, 'to': _cmpFlip[op]});
      if (_boundary.containsKey(op) && numbers) {
        _site(node, 'cmp-flip', {...binary, 'to': _cmpFlip[op]});
        _site(node, 'boundary', {...binary, 'to': _boundary[op]});
      }
      if ((op == '&&' || op == '||') && !_promotes(node)) _site(node, 'logical', {...binary, 'to': op == '&&' ? '||' : '&&'});
      if (numbers) {
        // Swaps that keep the expression's type: `/` makes a double, so int arithmetic swaps `*` with `~/`.
        final to = switch (op) {
          '+' => '-', '-' => '+',
          '*' => ints ? '~/' : (_doubleType(l) || _doubleType(r)) ? '/' : null,
          '~/' => ints ? '*' : null, '%' => '*',
          '/' => (_doubleType(l) || _doubleType(r)) ? '*' : null,
          _ => null,
        };
        // x * 1 and x / 1, x + 0 and x - 0 are the same value: such a swap is an equivalent fault.
        final identity = (op == '*' || op == '/' || op == '~/') ? 1 : (op == '+' || op == '-') ? 0 : null;
        bool isValue(Expression e, int v) => e is IntegerLiteral && e.value == v || e is DoubleLiteral && e.value == v;
        final equivalent = identity != null && (isValue(node.rightOperand, identity) || identity == 1 && op == '*' && isValue(node.leftOperand, 1));
        if (to != null && !equivalent) _site(node, 'arith', {...binary, 'to': to});
      }
    }
    super.visitBinaryExpression(node);
  }

  @override
  void visitBooleanLiteral(BooleanLiteral node) {
    if (!_skip(node)) _site(node, 'bool-literal', {'kind': 'replace', 'text': node.value ? 'false' : 'true'});
    super.visitBooleanLiteral(node);
  }

  @override
  void visitPrefixExpression(PrefixExpression node) {
    if (!_skip(node) && node.operator.lexeme == '!' && node.operand is! PrefixExpression && !_promotes(node)) {
      _site(node, 'remove-not', {'kind': 'unwrap', 'innerStart': node.operand.offset, 'innerEnd': node.operand.end});
    }
    super.visitPrefixExpression(node);
  }

  void _condition(Expression c) {
    if (_skip(c) || c is BooleanLiteral || _promotes(c)) return;
    // Equivalent to a fault already made: `!x` gets remove-not, a comparison gets cmp-flip.
    if (c is PrefixExpression && c.operator.lexeme == '!') return;
    if (c is BinaryExpression) {
      final op = c.operator.lexeme;
      if (op == '==' || op == '!=') return;
      if (_boundary.containsKey(op) && file.typed && _num(c.leftOperand.staticType) && _num(c.rightOperand.staticType)) return;
    }
    if (file.typed && !_bool(c.staticType)) return;
    _site(c, 'negate-cond', {'kind': 'negate'});
  }

  @override void visitIfStatement(IfStatement node) { if (node.caseClause == null) _condition(node.expression); super.visitIfStatement(node); }
  @override void visitWhileStatement(WhileStatement node) { _condition(node.condition); super.visitWhileStatement(node); }
  @override void visitConditionalExpression(ConditionalExpression node) { _condition(node.condition); super.visitConditionalExpression(node); }

  @override
  void visitReturnStatement(ReturnStatement node) {
    final e = node.expression;
    if (e != null && !_skip(node) && file.typed && e is! BooleanLiteral) {
      final t = e.staticType;
      // Only types whose replacement is certain to type-check: a bool's negation, a number's zero, an empty string.
      String? text;
      if (_bool(t)) text = '!(\u0000)';
      else if (t != null && t.isDartCoreInt) text = e is IntegerLiteral && e.value == 0 ? '1' : '0';
      else if (t != null && t.isDartCoreDouble) text = '0.0';
      else if (t != null && t.isDartCoreString) text = e is SimpleStringLiteral && e.value.isEmpty ? "'x'" : "''";
      final fn = node.thisOrAncestorOfType<FunctionBody>();
      if (text != null && fn != null && !fn.isAsynchronous && !fn.isGenerator) {
        _site(e, 'return-value', {'kind': 'template', 'template': text});
      }
    }
    super.visitReturnStatement(node);
  }

  @override
  void visitExpressionStatement(ExpressionStatement node) {
    final e = node.expression;
    final call = e is MethodInvocation || e is FunctionExpressionInvocation ||
        (e is AwaitExpression && (e.expression is MethodInvocation || e.expression is FunctionExpressionInvocation));
    final never = file.typed && e.staticType != null && e.staticType!.isBottom;
    // Logging is not behaviour a test should pin: removing a log call is a meaningless fault (as console.* in JS).
    if (_logging(e is AwaitExpression ? e.expression : e)) return super.visitExpressionStatement(node);
    if (call && !never && !_skip(node) && (node.parent is Block || node.parent is SwitchMember)) {
      _site(node, 'remove-call', {'kind': 'statement'});
    }
    super.visitExpressionStatement(node);
  }
}

const _logMethods = {'finest', 'finer', 'fine', 'config', 'info', 'warning', 'severe', 'shout', 'log', 'debug', 'warn',
  'error', 'trace', 'verbose', 'd', 'i', 'w', 'e', 'v', 't', 'f', 'wtf'};

bool _logging(Expression e) {
  if (e is! MethodInvocation) return false;
  final name = e.methodName.name;
  if (e.target == null) return name == 'print' || name == 'debugPrint' || name == 'log';
  final target = e.target!.toSource().toLowerCase();
  return _logMethods.contains(name) && (target.contains('log') || target == 'developer');
}

/// A test file: its test and group calls and where `main` starts.
class TestFile {
  TestFile(this.unit, this.info, this.content);
  final CompilationUnit unit;
  final LineInfo info;
  final String content;

  Map<String, dynamic> toJson() {
    final calls = <Map<String, dynamic>>[];
    unit.accept(_Calls(info, calls));
    Map<String, dynamic>? main;
    for (final d in unit.declarations) {
      if (d is FunctionDeclaration && d.name.lexeme == 'main') {
        final body = d.functionExpression.body;
        if (body is BlockFunctionBody) {
          main = {'kind': 'block', 'at': body.block.leftBracket.end};
        } else if (body is ExpressionFunctionBody) {
          main = {'kind': 'arrow', 'start': body.functionDefinition.offset, 'exprStart': body.expression.offset,
            'exprEnd': body.expression.end, 'end': body.end, 'void': d.returnType?.toSource() == 'void'};
        }
      }
    }
    final libraryTags = <String>[];
    for (final d in unit.directives) {
      for (final a in d.metadata) {
        if (a.name.name == 'Tags' && a.arguments != null) libraryTags.addAll(_strings(a.arguments!.arguments.firstOrNull?.argumentExpression));
      }
    }
    final importAt = importOffset(unit);
    return {'calls': calls, if (main != null) 'main': main, 'libraryTags': libraryTags, 'importAt': importAt};
  }
}

List<String> _strings(Expression? e) {
  if (e is SimpleStringLiteral) return [e.value];
  if (e is ListLiteral) return [for (final x in e.elements) if (x is SimpleStringLiteral) x.value];
  return const [];
}

class _Calls extends RecursiveAstVisitor<void> {
  _Calls(this.info, this.calls);
  final LineInfo info;
  final List<Map<String, dynamic>> calls;
  @override
  void visitMethodInvocation(MethodInvocation node) {
    final args = node.argumentList.arguments;
    final firstArg = args.firstOrNull;
    final first = firstArg is NamedArgument ? null : firstArg?.argumentExpression;
    if (node.target == null && first is StringLiteral) {
      final at = info.getLocation(node.offset);
      final tags = <String>[];
      var unknownTags = false;
      for (final a in args) {
        if (a is NamedArgument && a.name.lexeme == 'tags') {
          final got = _strings(a.argumentExpression);
          tags.addAll(got);
          if (got.isEmpty) unknownTags = true;
        }
      }
      // The title as written: the literal's source without its quotes, before any interpolation runs (K10).
      final raw = first.toSource();
      calls.add({'line': at.lineNumber, 'col': at.columnNumber, 'name': node.methodName.name,
        'title': _unquote(raw), 'tags': tags, if (unknownTags) 'unknownTags': true});
    }
    super.visitMethodInvocation(node);
  }
}

String _unquote(String raw) {
  var s = raw;
  if (s.startsWith('r')) s = s.substring(1);
  for (final q in ["'''", '"""', "'", '"']) {
    if (s.startsWith(q) && s.endsWith(q) && s.length >= 2 * q.length) return s.substring(q.length, s.length - q.length);
  }
  return s;
}
