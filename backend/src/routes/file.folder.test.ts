import path from 'path';
import { resolveSafeFolder } from './file.routes';
import { config } from '../config';

describe('resolveSafeFolder (anti path-traversal)', () => {
  it('returns the fallback when no folder is requested', () => {
    expect(resolveSafeFolder(undefined, '2026/12')).toBe('2026/12');
    expect(resolveSafeFolder('', '2026/12')).toBe('2026/12');
  });

  it('accepts simple nested folders', () => {
    expect(resolveSafeFolder('avatars', 'x')).toBe('avatars');
    expect(resolveSafeFolder('courses/covers_1', 'x')).toBe('courses/covers_1');
    expect(resolveSafeFolder('/courses/', 'x')).toBe('courses');
  });

  it.each(['..', '../etc', 'a/../../b', '..\\windows', '/etc/passwd/..', 'a b', 'a%2e%2e', 'a\0b', '.hidden', 'C:\\temp'])(
    'rejects %p',
    (value) => {
      expect(() => resolveSafeFolder(value, 'x')).toThrow();
    }
  );

  it('rejects non-string values', () => {
    expect(() => resolveSafeFolder(['a'], 'x')).toThrow();
    expect(() => resolveSafeFolder({}, 'x')).toThrow();
  });

  it('always resolves inside the upload directory', () => {
    const root = path.resolve(config.uploadDir);
    const resolved = path.resolve(root, resolveSafeFolder('a/b', 'x'));
    expect(resolved.startsWith(root + path.sep)).toBe(true);
  });
});
