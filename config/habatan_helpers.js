const fs = require('fs');
const path = require('path');

const PART_ORDER = [
  'Part 1', 'Part 2', 'Part 3',
  'Read & Think', 'Read & Think 1', 'Read & Think 2',
  'Stage Activity',
  "Let's Read", "Let's Read 1", "Let's Read 2", "Let's Read 3"
];

function loadJson(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, name), 'utf8'));
}

function getHabatanData() {
  const habatanE = loadJson('habatan_E.json');
  const habatanExtra = loadJson('habatan_2500.json');

  const elemGrades = [3, 4, 5, 6].map((grade) => {
    const list = habatanE.filter((item) => item.grade === grade);
    if (grade <= 4) {
      const tMap = new Map();
      for (const item of list) {
        const t = item.part || 'General';
        if (!tMap.has(t)) tMap.set(t, []);
        tMap.get(t).push(item);
      }
      const themes = Array.from(tMap.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      return { grade, themes, units: [], wordCount: list.length };
    }
    const uMap = new Map();
    for (const item of list) {
      const u = item.unit || 1;
      if (!uMap.has(u)) uMap.set(u, new Map());
      const pMap = uMap.get(u);
      const pKey = item.part || '';
      if (!pMap.has(pKey)) pMap.set(pKey, []);
      pMap.get(pKey).push(item);
    }
    const units = Array.from(uMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([unit, pMap]) => {
        const parts = Array.from(pMap.entries())
          .sort((a, b) => {
            const ia = PART_ORDER.indexOf(a[0]);
            const ib = PART_ORDER.indexOf(b[0]);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
          })
          .map(([part, words]) => ({ part: part || null, words }));
        return { unit, parts, wordCount: parts.reduce((s, p) => s + p.words.length, 0) };
      });
    return { grade, themes: [], units, wordCount: list.length };
  });

  const nhBooks = [1, 2, 3].map((grade) => {
    const list = loadJson(`habatan_NH${grade}.json`);
    const unitMap = new Map();
    for (const item of list) {
      if (!unitMap.has(item.unit)) unitMap.set(item.unit, new Map());
      const pKey = item.part || '';
      const pMap = unitMap.get(item.unit);
      if (!pMap.has(pKey)) pMap.set(pKey, []);
      pMap.get(pKey).push(item);
    }
    const units = Array.from(unitMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([unit, pMap]) => {
        const parts = Array.from(pMap.entries())
          .sort((a, b) => {
            const ia = PART_ORDER.indexOf(a[0]);
            const ib = PART_ORDER.indexOf(b[0]);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
          })
          .map(([part, words]) => ({ part: part || null, words }));
        return { unit, parts, wordCount: parts.reduce((s, p) => s + p.words.length, 0) };
      });
    return { grade, units, wordCount: list.length };
  });

  const extraByThemeGrade = [1, 2, 3].map((grade) => {
    const map = new Map();
    for (const item of habatanExtra) {
      if (item.themeGrade !== grade) continue;
      if (!map.has(item.theme)) map.set(item.theme, []);
      map.get(item.theme).push(item);
    }
    const themes = Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    const wordCount = themes.reduce((sum, [, list]) => sum + list.length, 0);
    return { grade, themes, wordCount };
  });

  return {
    elemGrades,
    elemCount: habatanE.length,
    nhBooks,
    extraByThemeGrade,
    extraCount: habatanExtra.length
  };
}

module.exports = { getHabatanData };
