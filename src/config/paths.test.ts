import { expandHome } from '../io/paths.ts';
import { describe, expect, it } from 'vitest';
import { TabaneError } from '../core/errors.ts';
import { configDir, configPath, stateDir, type Environment } from './paths.ts';

const linux = (variables: Record<string, string> = {}): Environment => ({
  platform: 'linux',
  homeDir: '/home/user',
  variables,
});

const windows = (variables: Record<string, string> = {}): Environment => ({
  platform: 'win32',
  homeDir: 'C:\\Users\\user',
  variables,
});

describe('expandHome', () => {
  it('expands ~ and ~/', () => {
    expect(expandHome('~', '/home/user', 'linux')).toBe('/home/user');
    expect(expandHome('~/a/b', '/home/user', 'linux')).toBe('/home/user/a/b');
  });

  it('expands ~\\ only on Windows', () => {
    expect(expandHome('~\\a', 'C:\\Users\\user', 'win32')).toBe('C:\\Users\\user\\a');
    expect(expandHome('~\\a', '/home/user', 'linux')).toBe('~\\a');
  });

  it('leaves other paths alone', () => {
    expect(expandHome('/etc/x', '/home/user', 'linux')).toBe('/etc/x');
    expect(expandHome('~other/x', '/home/user', 'linux')).toBe('~other/x');
  });
});

describe('configDir', () => {
  it('defaults to ~/.config/tabane', () => {
    expect(configDir(linux())).toBe('/home/user/.config/tabane');
    expect(configPath(linux())).toBe('/home/user/.config/tabane/config.json');
  });

  it('uses an absolute XDG_CONFIG_HOME and ignores a relative one', () => {
    expect(configDir(linux({ XDG_CONFIG_HOME: '/xdg' }))).toBe('/xdg/tabane');
    expect(configDir(linux({ XDG_CONFIG_HOME: 'relative' }))).toBe('/home/user/.config/tabane');
  });

  it('prefers TABANE_CONFIG_DIR, expanding ~/', () => {
    expect(configDir(linux({ TABANE_CONFIG_DIR: '/opt/t', XDG_CONFIG_HOME: '/xdg' }))).toBe('/opt/t');
    expect(configDir(linux({ TABANE_CONFIG_DIR: '~/t' }))).toBe('/home/user/t');
  });

  it('rejects a relative TABANE_CONFIG_DIR', () => {
    expect(() => configDir(linux({ TABANE_CONFIG_DIR: 'rel' }))).toThrow(TabaneError);
  });

  it('uses APPDATA on Windows', () => {
    expect(configDir(windows({ APPDATA: 'C:\\Users\\user\\AppData\\Roaming' }))).toBe(
      'C:\\Users\\user\\AppData\\Roaming\\tabane',
    );
    expect(configDir(windows())).toBe('C:\\Users\\user\\AppData\\Roaming\\tabane');
  });
});

describe('stateDir', () => {
  it('defaults to ~/.local/state/tabane', () => {
    expect(stateDir(linux())).toBe('/home/user/.local/state/tabane');
    expect(stateDir(linux({ XDG_STATE_HOME: '/s' }))).toBe('/s/tabane');
    expect(stateDir(linux({ TABANE_STATE_DIR: '/x' }))).toBe('/x');
  });

  it('uses LOCALAPPDATA on Windows', () => {
    expect(stateDir(windows({ LOCALAPPDATA: 'D:\\local' }))).toBe('D:\\local\\tabane');
    expect(stateDir(windows())).toBe('C:\\Users\\user\\AppData\\Local\\tabane');
  });
});
