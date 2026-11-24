/**
 * @jest-environment jsdom
 */

const fs = require('fs');
const path = require('path');

describe('Frontend script.js utilities', () => {
  beforeAll(() => {
    // Provide jQuery mock/implementation on window
    const $ = require('jquery');
    global.$ = $;
    global.jQuery = $;

    // Load script.js into global context
    const scriptCode = fs.readFileSync(path.join(__dirname, '../public/javascripts/script.js'), 'utf8');
    eval(scriptCode);
  });

  describe('getCookieObject', () => {
    beforeEach(() => {
      // Clear document.cookie
      Object.defineProperty(document, 'cookie', {
        writable: true,
        value: '',
      });
    });

    test('returns empty object when document.cookie is empty', () => {
      document.cookie = '';
      expect(getCookieObject()).toEqual({});
    });

    test('parses single cookie correctly', () => {
      document.cookie = 'username=josh';
      expect(getCookieObject()).toEqual({ username: 'josh' });
    });

    test('parses multiple cookies and trims whitespace around keys', () => {
      document.cookie = 'username=josh; session_token=abc123xyz; theme=dark';
      const cookies = getCookieObject();
      expect(cookies).toEqual({
        username: 'josh',
        session_token: 'abc123xyz',
        theme: 'dark',
      });
      expect(cookies.session_token).toBe('abc123xyz');
      expect(cookies.theme).toBe('dark');
    });
  });

  describe('FYshuffle', () => {
    test('handles empty and single-element arrays', () => {
      expect(FYshuffle([])).toEqual([]);
      expect(FYshuffle([1])).toEqual([1]);
    });

    test('shuffles 2-element arrays containing all items', () => {
      const arr = ['a', 'b'];
      const result = FYshuffle(arr);
      expect(result).toHaveLength(2);
      expect(result).toContain('a');
      expect(result).toContain('b');
    });

    test('preserves all items and length for multi-element array', () => {
      const original = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const copy = [...original];
      const shuffled = FYshuffle(copy);

      expect(shuffled).toHaveLength(10);
      expect(shuffled.sort((a, b) => a - b)).toEqual(original);
    });
  });

  describe('parallelShuffle', () => {
    test('shuffles two arrays in exact lockstep', () => {
      const a = [1, 2, 3, 4, 5];
      const b = ['one', 'two', 'three', 'four', 'five'];
      const map = { 1: 'one', 2: 'two', 3: 'three', 4: 'four', 5: 'five' };

      const [shuffledA, shuffledB] = parallelShuffle(a, b);
      expect(shuffledA).toHaveLength(5);
      expect(shuffledB).toHaveLength(5);

      for (let i = 0; i < shuffledA.length; i++) {
        expect(map[shuffledA[i]]).toBe(shuffledB[i]);
      }
    });
  });

  describe('getGrid', () => {
    test('returns expected layouts for different item counts', () => {
      expect(getGrid({ length: 36, even: false })).toEqual({ length: 36, colspan: 2, rowheight: 15 });
      expect(getGrid({ length: 25, even: false })).toEqual({ length: 24, colspan: 2, rowheight: 24 });
      expect(getGrid({ length: 16, even: true })).toEqual({ length: 16, colspan: 3, rowheight: 24 });
      expect(getGrid({ length: 9, even: false })).toEqual({ length: 9, colspan: 4, rowheight: 32 });
      // 9 items is skipped when data.even is true
      expect(getGrid({ length: 9, even: true })).toEqual({ length: 8, colspan: 3, rowheight: 49 });
      expect(getGrid({ length: 2, even: false })).toEqual({ length: 4, colspan: 6, rowheight: 49 });
    });
  });

  describe('altOnly', () => {
    test('replaces image element with its alt text', () => {
      document.body.innerHTML = '<div id="container"><img id="broken" alt="Dog image" src="broken.jpg"></div>';
      const img = document.getElementById('broken');
      altOnly(img);
      expect(document.getElementById('container').innerHTML).toBe('Dog image');
    });
  });

  describe('fitText', () => {
    test('does not spiral down to minFontSize on auto-height elements with minor vertical overhang', () => {
      document.body.innerHTML = '<style>#card { font-size: 40px; }</style><div id="card">cat</div>';
      const card = document.getElementById('card');
      const getFs = () => parseFloat(card.style.fontSize) || 40;
      Object.defineProperties(card, {
        clientWidth: { get: () => 200 },
        scrollWidth: { get: () => 100 },
        clientHeight: { get: () => Math.round(getFs() * 1.2) },
        scrollHeight: { get: () => Math.round(getFs() * 1.2) + 2 },
      });

      fitText('#card');
      expect(parseFloat(card.style.fontSize)).toBe(40);
    });

    test('still shrinks vertically in fixed-height containers', () => {
      document.body.innerHTML = '<div id="slide" style="font-size: 40px;">hello</div>';
      const slide = document.getElementById('slide');
      const getFs = () => parseFloat(slide.style.fontSize) || 40;
      Object.defineProperties(slide, {
        clientWidth: { get: () => 200 },
        scrollWidth: { get: () => 100 },
        clientHeight: { get: () => 30 },
        scrollHeight: { get: () => Math.round(getFs() * 1.2) },
      });

      fitText('#slide');
      expect(parseFloat(slide.style.fontSize)).toBe(25);
    });
  });

  describe('setupMenuReturn', () => {
    const setPath = (p) => window.history.replaceState({}, '', p);
    const setReferrer = (ref) => Object.defineProperty(document, 'referrer', { configurable: true, value: ref });

    beforeEach(() => {
      sessionStorage.clear();
      setReferrer('');
      document.body.innerHTML = '';
    });

    test('records /teachers route and overrides activity #home button', () => {
      setPath('/teachers/NH');
      setupMenuReturn();
      expect(sessionStorage.getItem('teacher_return')).toBe('/teachers/NH');

      setPath('/things/town');
      document.body.innerHTML = '<button id="home" onclick="location.href=\'/things\'"></button>';
      setupMenuReturn();
      const homeBtn = document.getElementById('home');
      expect(homeBtn.onclick.toString()).toContain('teacherReturn');
    });

    test('records /teachers referrer on direct/new-tab navigation', () => {
      setPath('/pages/DailySchedule.html');
      setReferrer(`${window.location.origin}/teachers/LT`);
      document.body.innerHTML = '<button id="home"></button>';
      setupMenuReturn();
      expect(sessionStorage.getItem('teacher_return')).toBe('/teachers/LT');
      expect(typeof document.getElementById('home').onclick).toBe('function');
    });

    test('clears teacher_return on student menu and leaves student #home untouched', () => {
      sessionStorage.setItem('teacher_return', '/teachers/NH');
      setPath('/things');
      setupMenuReturn();
      expect(sessionStorage.getItem('teacher_return')).toBeNull();

      setPath('/things/town');
      document.body.innerHTML = '<button id="home"></button>';
      setupMenuReturn();
      expect(document.getElementById('home').onclick).toBeNull();
    });

    test('does not override #home inside #navbar or #sidenavbar', () => {
      sessionStorage.setItem('teacher_return', '/teachers/NH');
      setPath('/tools/lp');
      document.body.innerHTML = '<ul id="sidenavbar"><button id="home"></button></ul>';
      setupMenuReturn();
      expect(document.getElementById('home').onclick).toBeNull();
    });
  });
});
