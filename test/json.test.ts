import { describe, expect, it } from 'vitest';

import { extractJsonObject } from '../src/json.js';

describe('extractJsonObject', () => {
  it('parses a bare object', () => {
    expect(extractJsonObject('{"a":1}')).toEqual({ a: 1 });
  });

  it('parses through a markdown fence', () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('parses an unlabelled fence', () => {
    expect(extractJsonObject('```\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('ignores prose wrapped around the object', () => {
    expect(extractJsonObject('Here you go:\n{"a":1}\nHope that helps.')).toEqual({ a: 1 });
  });

  it('does not truncate on a brace inside a string', () => {
    const raw = 'text {"note":"patient said }goodbye{ today","ok":true} tail';
    expect(extractJsonObject(raw)).toEqual({
      note: 'patient said }goodbye{ today',
      ok: true,
    });
  });

  it('handles an escaped quote inside a string', () => {
    expect(extractJsonObject('{"q":"she said \\"fine\\""}')).toEqual({ q: 'she said "fine"' });
  });

  it('handles nested objects', () => {
    expect(extractJsonObject('{"a":{"b":{"c":1}}}')).toEqual({ a: { b: { c: 1 } } });
  });

  it('throws when there is no object at all', () => {
    expect(() => extractJsonObject('I could not do that.')).toThrow(SyntaxError);
  });

  it('throws on an unterminated object', () => {
    expect(() => extractJsonObject('{"a":1')).toThrow(SyntaxError);
  });
});
