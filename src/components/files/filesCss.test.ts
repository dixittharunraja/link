import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';
import { GRID_CELL_H, GRID_GAP, GRID_MIN_W, GRID_PAD, LIST_HEADER_H, LIST_ROW_H } from './fileTypes';
import { transferSpeed } from './transferSpeed';
import { formatSpeed } from '../../i18n';

const css = readFileSync(resolve(__dirname, 'files.css'), 'utf8');

/** The body of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const start = css.indexOf(`\n${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

// The windowing math in DirectoryView assumes the sizes the stylesheet gives rows and tiles.
describe('files.css geometry', () => {
  it('matches the row, header and tile sizes in fileTypes.ts', () => {
    expect(rule('.fxf-list-header')).toContain(`height: ${LIST_HEADER_H}px;`);
    expect(rule('.fx-row.fxf-row')).toContain(`height: ${LIST_ROW_H}px;`);
    expect(rule('.fx-cell.fxf-cell')).toContain(`height: ${GRID_CELL_H}px;`);
    const grid = rule('.fxf-grid');
    expect(grid).toContain(`gap: ${GRID_GAP}px;`);
    expect(grid).toContain(`padding: ${GRID_PAD}px;`);
    expect(grid).toContain(`minmax(${GRID_MIN_W}px, 1fr)`);
  });

  it('has no endless animation of its own', () => {
    expect(css).not.toMatch(/infinite/);
  });
});

describe('transferSpeed', () => {
  it('waits for bytes and a fifth of a second, then averages from the start', () => {
    expect(transferSpeed(null, 100, 5000)).toBe('');
    expect(transferSpeed({ time: 0, bytes: 100 }, 100, 5000)).toBe('');
    expect(transferSpeed({ time: 0, bytes: 0 }, 100, 100)).toBe('');
    expect(transferSpeed({ time: 0, bytes: 1024 }, 3072, 1000)).toBe(formatSpeed(2048));
  });
});
