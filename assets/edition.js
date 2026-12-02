/* 教材版本落点投影：把 data/mappings/<version>-<subject>.json 变成内存里的落点表，供诊断页与图谱页共用。
 * 浏览器里是 window.CnmEdition，Node 里 require() 即可。纯函数、无 DOM；调用方负责 fetch 与读写档案。
 * 规则见 docs/hujiao-mapping-plan.md：不改写 topic 对象；没有映射条目的点一律写成「该版本暂未覆盖」，
 * 不退回人教版的 grade / semester / chapter。
 * 数学＋沪教时 load 同时取小学（primary）与初中（junior）两个文件并合并；落点对象带各自的 stage。沪教的六年级是初中预备年级：
 * stage 为 junior 且 grade 为 6 的落点册键写成「预备上」「预备下」、册名写「六年级（预备）上册」，不与人教六年级（小学）混在一起。
 * 物理＋沪科技版（hukeji）没有 primary：load 同时取初中（hukeji-physics-junior.json）与高中（hukeji-physics-senior.json）两个文件并合并，
 * 合并后 hasJunior、hasSenior 都为 true，parts 为 { junior, senior }；预备年级只属于数学，物理的落点不套这套逻辑。
 * 高中六册的落点册键是册名（必修一、必修二、必修三、选必一、选必二、选必三），由映射里的 grade/term 对出来（10/1、10/2、11/1、11/2、12/1、12/2），
 * 章名照 unit 原样显示；同一学期内的单元按 unit 里的章号排序（文件里的书写顺序不一定是章号顺序）。
 * 物理的任一文件加载失败时 load 不抛错，返回 failed 为 true 的空落点表（所有点按「该版本暂未覆盖」处理），与数学初中文件失败时「按没有初中落点处理」同一思路。 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CnmEdition = api;
})(typeof window !== 'undefined' ? window : this, function (root) {
  'use strict';

  var RENJIAO = 'renjiao';
  var HUJIAO = 'hujiao';
  var HUKEJI = 'hukeji';
  var VERSIONS = [RENJIAO, HUJIAO, HUKEJI];
  var VERSION_NAMES = { renjiao: '人教版', hujiao: '沪教版', hukeji: '沪科技版' };
  var UNCOVERED = '该版本暂未覆盖';
  var DRAFT_NOTE = '册次依据为草稿';
  var PREP_NOTE = '沪教版的六年级是初中预备年级，小学册次未收录，这里没有六年级的册次。';
  var EMPTY_VOLUME_NOTE = '沪教版这一册暂时没有收录知识点（该版本暂未覆盖）。';
  var BEYOND_PRIMARY_NOTE = '沪教版初中、高中的册次暂未收录（一期只有小学），该版本暂未覆盖。';
  var BEYOND_JUNIOR_NOTE = '沪教版数学目前只收录小学和初中（六至九年级），高中暂未收录，该版本暂未覆盖。';
  var JUNIOR_MISSING_NOTE = '沪教版八年级下册、九年级下册教材尚未上架，相关知识点暂未覆盖。';
  var JUNIOR_HINT = '沪教版数学收录小学一至五年级和初中六至九年级（六年级是初中预备年级）；八年级下册、九年级下册教材尚未上架，相关知识点暂未覆盖。';
  var HUKEJI_EMPTY_NOTE = '沪科技版这一册暂时没有收录知识点（该版本暂未覆盖）。';
  var HUKEJI_BEYOND_NOTE = '沪科技版物理目前只收录初中八、九年级，高中暂未收录，该版本暂未覆盖。';
  var HUKEJI_BEYOND_SENIOR_NOTE = '沪科技版物理收录初中八、九年级和高中必修一至必修三、选必一至选必三，这个范围暂未收录，该版本暂未覆盖。';
  var HUKEJI_HINT = '沪科技版物理收录初中八、九年级（五•四学制四册，含八年级下册、九年级下册）';
  var HUKEJI_SENIOR_HINT = '沪科技版物理收录初中八、九年级（五•四学制四册，含八年级下册、九年级下册）和高中必修一至必修三、选必一至选必三六册';
  var SENIOR_PHYSICS_VOLUMES = { '10-1': '必修一', '10-2': '必修二', '11-1': '必修三', '11-2': '选必一', '12-1': '选必二', '12-2': '选必三' };
  var SENIOR_PHYSICS_TITLES = {
    '必修一': '必修一 · 必修第一册', '必修二': '必修二 · 必修第二册', '必修三': '必修三 · 必修第三册',
    '选必一': '选必一 · 选择性必修第一册', '选必二': '选必二 · 选择性必修第二册', '选必三': '选必三 · 选择性必修第三册'
  };
  var CN_DIGIT = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
  var NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  var FAR = 1e12;

  function engine() {
    if (root && root.DiagEngine) return root.DiagEngine;
    if (typeof require === 'function') return require('../diagnose/engine.js');
    throw new Error('需要先加载 diagnose/engine.js');
  }

  function semesterOf(term) { return term === 2 ? '下' : '上'; }

  /** 版本显示名：renjiao 人教版、hujiao 沪教版、hukeji 沪科技版；不认识的版本按人教版。 */
  function editionName(version) { return VERSION_NAMES[version] || VERSION_NAMES[RENJIAO]; }

  /** 初中预备年级：只有数学沪教的 junior 落点里 grade 为 6 的才是，人教版的六年级、primary 和其它学科（subject 给了且不是 math）都不算。 */
  function isPrep(stage, grade, subject) { return stage === 'junior' && grade === 6 && (subject == null || subject === 'math'); }

  /** 第 grade 年级第 term 学期 -> 诊断已有的册键，如 '三上'。预备年级（数学 junior 且 grade 6）写 '预备上' / '预备下'。 */
  function volumeKey(grade, term, stage, subject) {
    if (stage === 'senior') return SENIOR_PHYSICS_VOLUMES[grade + '-' + term] || grade + '-' + term;
    return (isPrep(stage, grade, subject) ? '预备' : NUM[grade]) + semesterOf(term);
  }

  function volumeTitle(grade, term, stage, subject) {
    if (stage === 'senior') {
      var vk = volumeKey(grade, term, stage, subject);
      return SENIOR_PHYSICS_TITLES[vk] || vk;
    }
    return (isPrep(stage, grade, subject) ? '六年级（预备）' : NUM[grade] + '年级') + (term === 2 ? '下册' : '上册');
  }

  /** 映射文件相对站点根目录的路径：primary 是 <版本>-<学科>.json，其它学段在文件名后加 -<学段>。 */
  function mappingPath(version, subject, stage) {
    return 'data/mappings/' + version + '-' + subject + (stage && stage !== 'primary' ? '-' + stage : '') + '.json';
  }

  /** 单元名里的章号（「第十一章 气体、液体和固体」-> 11）；认不出返回 0。 */
  function chapterNo(unit) {
    var m = /^第([一二三四五六七八九十]+)章/.exec(String(unit || ''));
    if (!m) return 0;
    var t = m[1];
    if (t.charAt(0) === '十') return 10 + (t.length > 1 ? CN_DIGIT[t.charAt(1)] || 0 : 0);
    return CN_DIGIT[t.charAt(0)] || 0;
  }

  /**
   * 映射文件 -> 落点表 P。entries 的书写顺序就是教学顺序，保留为 order。
   * P.byId[id] = { stage, grade, term, semester, unit, chapter, note, volume, order, unitOrder, covered: true }
   * 不碰任何 topic 对象。
   */
  function buildPlacement(mapping) {
    if (!mapping || typeof mapping !== 'object' || !mapping.entries || typeof mapping.entries !== 'object' || Array.isArray(mapping.entries)) {
      throw new Error('映射文件格式不对');
    }
    var byId = Object.create(null);
    var unitFirst = Object.create(null);
    var order = 0;
    var stage = mapping.stage || 'primary';
    var senior = stage === 'senior';
    var unitRank = Object.create(null);
    if (senior) {
      var units = [];
      Object.keys(mapping.entries).forEach(function (id) {
        var e = mapping.entries[id];
        var uk = e.grade + '|' + e.term + '|' + e.unit;
        if (unitRank[uk] === undefined) { unitRank[uk] = -1; units.push({ uk: uk, e: e, i: units.length }); }
      });
      units.sort(function (a, b) {
        return (a.e.grade * 10 + a.e.term) - (b.e.grade * 10 + b.e.term) || chapterNo(a.e.unit) - chapterNo(b.e.unit) || a.i - b.i;
      }).forEach(function (u, i) { unitRank[u.uk] = i; });
    }
    Object.keys(mapping.entries).forEach(function (id) {
      var e = mapping.entries[id];
      var uk = e.grade + '|' + e.term + '|' + e.unit;
      if (unitFirst[uk] === undefined) unitFirst[uk] = senior ? unitRank[uk] : order;
      byId[id] = {
        id: id,
        stage: stage,
        grade: e.grade,
        term: e.term,
        semester: semesterOf(e.term),
        unit: e.unit,
        chapter: e.chapter || '',
        note: e.note || '',
        volume: volumeKey(e.grade, e.term, stage, mapping.subject),
        order: order,
        unitOrder: unitFirst[uk],
        covered: true
      };
      order++;
    });
    return {
      version: mapping.version,
      subject: mapping.subject,
      stage: stage,
      stages: [stage],
      hasJunior: stage === 'junior',
      hasSenior: senior,
      status: mapping.status || 'draft',
      label: mapping.label || '',
      byId: byId,
      count: order
    };
  }

  /** 合并两个相邻学段的落点表：小学＋初中（数学沪教）或初中＋高中（物理沪科技）。id 必须互斥，order 接在前一份后面；任何一边对不上就抛错，由调用方降级。 */
  function mergePlacements(a, b) {
    var seniorPair = !!a && !!b && a.stage === 'junior' && b.stage === 'senior';
    if (!a || !b || a.version !== b.version || a.subject !== b.subject || !(seniorPair || (a.stage === 'primary' && b.stage === 'junior'))) {
      throw new Error('两份映射不能合并');
    }
    var byId = Object.create(null);
    Object.keys(a.byId).forEach(function (id) { byId[id] = a.byId[id]; });
    Object.keys(b.byId).forEach(function (id) {
      if (byId[id]) throw new Error('两份映射有重复的知识点：' + id);
      var p = Object.assign({}, b.byId[id]);
      p.order += a.count;
      p.unitOrder += a.count;
      byId[id] = p;
    });
    var parts = {};
    parts[a.stage] = a.count;
    parts[b.stage] = b.count;
    return {
      version: a.version,
      subject: a.subject,
      stage: a.stage,
      stages: [a.stage, b.stage],
      hasJunior: true,
      hasSenior: seniorPair,
      status: a.status === 'reviewed' && b.status === 'reviewed' ? 'reviewed' : 'draft',
      label: a.label,
      byId: byId,
      count: a.count + b.count,
      parts: parts
    };
  }

  /** 没写 version 时的默认版本：物理是沪科技版，其它是沪教版。 */
  function defaultVersion(subject) { return subject === 'physics' ? HUKEJI : HUJIAO; }

  /** 文件加载失败时的空落点表：没有任何落点，failed 为 true，各处据此写「加载失败」而不是「高中暂未收录」之类。 */
  function failedPlacement(version, subject, stage) {
    return {
      version: version, subject: subject, stage: stage, stages: [stage], hasJunior: false, hasSenior: false, status: 'draft', label: '',
      byId: Object.create(null), count: 0, failed: true
    };
  }

  function loadStage(o, stage) {
    var f = o.fetch || (root && root.fetch && root.fetch.bind(root));
    var url = (o.base || '') + mappingPath(o.version || defaultVersion(o.subject), o.subject || 'math', stage);
    return Promise.resolve().then(function () { return f(url); }).then(function (r) {
      if (!r.ok) throw new Error('映射文件加载失败：' + r.status);
      return r.json();
    }).then(buildPlacement);
  }

  /**
   * 拉取并建表。opts: { fetch, base, version, subject, stage }。
   * 给了 stage 就只取那一个文件；没给 stage 时：数学＋沪教取小学并尝试合并初中（初中文件加载失败或对不上就只用小学，不报错），
   * 物理取初中与高中两个文件合并（没有 primary；任一文件加载失败或合并不了都不抛错，返回 failed 的空落点表），其它学科只取小学。
   */
  function load(opts) {
    var o = opts || {};
    if (o.stage) return loadStage(o, o.stage);
    if (o.subject === 'physics') {
      var version = o.version || HUKEJI;
      return Promise.all([loadStage(o, 'junior'), loadStage(o, 'senior')]).then(function (parts) {
        return mergePlacements(parts[0], parts[1]);
      }).catch(function () { return failedPlacement(version, 'physics', 'junior'); });
    }
    var main = loadStage(o, 'primary');
    if ((o.version || HUJIAO) !== HUJIAO || (o.subject || 'math') !== 'math') return main;
    return main.then(function (P) {
      return loadStage(o, 'junior').then(function (J) {
        try { return mergePlacements(P, J); } catch (e) { return P; }
      }, function () { return P; });
    });
  }

  function placementOf(P, id) { return (P && P.byId[id]) || null; }

  function isCovered(P, id) { return !!placementOf(P, id); }

  /** 排序用的数：年级、学期、单元首次出现的位置、条目顺序；没有落点的排最后。 */
  function orderKey(P, id) {
    var p = placementOf(P, id);
    if (!p) return FAR;
    return (p.grade * 10 + p.term) * 1e6 + p.unitOrder * 1e3 + p.order;
  }

  /** 按落点排序（年级、学期、文件里的单元先后、单元内顺序）；没有落点的保持原相对顺序排在最后。 */
  function sortIds(P, ids) {
    return ids.map(function (id, i) { return { id: id, k: orderKey(P, id), i: i }; })
      .sort(function (a, b) { return a.k - b.k || a.i - b.i; })
      .map(function (x) { return x.id; });
  }

  /** 章节文案：没传落点表（人教版）原样返回 topic.chapter；沪教版有落点写单元名（有节名再接节名），没有写「该版本暂未覆盖」。 */
  function chapterText(P, topic) {
    if (!P) return (topic && topic.chapter) || '';
    var p = placementOf(P, topic && topic.id);
    if (!p) return UNCOVERED;
    return p.chapter ? p.unit + ' · ' + p.chapter : p.unit;
  }

  /** 给 engine.chapterSummary 的 view：按落点的册与单元分章，没有落点的单独一章排最后。 */
  function chapterView(P) {
    return {
      chapterOf: function (t) {
        var p = placementOf(P, t.id);
        return p
          ? { volume: p.volume, chapterNo: '', chapterName: p.unit, section: '' }
          : { volume: '', chapterNo: '', chapterName: UNCOVERED, section: '' };
      },
      order: function (t) { return orderKey(P, t.id); }
    };
  }

  /** 给 engine.filterByProgress 的取值函数：读落点的年级与学期；没有落点返回 null（当作保留）。高中按册（必修 / 选必）不拆上下册，也一律保留。 */
  function progressPlace(P) {
    return function (id) {
      var p = placementOf(P, id);
      return p && p.stage !== 'senior' ? { grade: p.grade, semester: p.semester } : null;
    };
  }

  /** 学习进度再滤一层。进度为「上」时去掉「当前年级、落点学期为下」的点，curGrade 为 null 时所有落点为下的点。 */
  function filterByProgress(graph, P, ids, progress, curGrade) {
    return engine().filterByProgress(graph, ids, progress, curGrade, progressPlace(P));
  }

  /** 加载失败的说明；没失败返回空串。 */
  function failedNote(P) {
    return P && P.failed ? editionName(P.version) + '册次文件加载失败，暂按没有落点处理（不会退回人教版册次），请刷新后重试。' : '';
  }

  /** 某册没有收录知识点的说明。 */
  function emptyNote(P) { return P && P.version === HUKEJI ? HUKEJI_EMPTY_NOTE : EMPTY_VOLUME_NOTE; }

  /** 年级筛选下目录顶部的说明（explore 用）；gradeNumber 为 NaN（不筛年级）时只在加载失败时有说明。 */
  function gradeNote(P, gradeNumber) {
    if (!P) return '';
    if (P.failed) return failedNote(P);
    if (P.version === HUKEJI) return gradeNumber >= 10 && !P.hasSenior ? HUKEJI_BEYOND_NOTE : '';
    return P.hasJunior
      ? (gradeNumber >= 10 ? BEYOND_JUNIOR_NOTE : gradeNumber === 8 || gradeNumber === 9 ? JUNIOR_MISSING_NOTE : '')
      : (gradeNumber === 6 ? PREP_NOTE : gradeNumber >= 7 ? BEYOND_PRIMARY_NOTE : '');
  }

  /** 某年级没有任何知识点时的说明（tree 用）。 */
  function gradeEmptyNote(P, grade) {
    if (P && P.failed) return failedNote(P);
    if (P && P.version === HUKEJI) return grade >= 10 ? beyondNote(P) : HUKEJI_EMPTY_NOTE;
    if (P && P.hasJunior) return grade >= 10 ? BEYOND_JUNIOR_NOTE : EMPTY_VOLUME_NOTE;
    if (grade === 6) return PREP_NOTE;
    if (grade >= 7) return BEYOND_PRIMARY_NOTE;
    return EMPTY_VOLUME_NOTE;
  }

  /** 诊断页版本卡片里该版本的范围说明（不含草稿提示）。 */
  function scopeHint(P) {
    if (P && P.failed) return failedNote(P);
    if (P && P.version === HUKEJI) return P.hasSenior ? HUKEJI_SENIOR_HINT : HUKEJI_HINT;
    return P && P.hasJunior ? JUNIOR_HINT : '';
  }

  function isPrimaryScope(scope) {
    return /^[一二三四五六](年级|[上下])$/.test(String(scope == null ? '' : scope).trim());
  }

  function isSeniorBook(key) { return Object.prototype.hasOwnProperty.call(SENIOR_PHYSICS_TITLES, key); }

  /** 这张落点表能不能回答这个范围：一至六年级总是能（六年级没有初中文件时回空态说明），七至九年级要初中文件加载成功。 */
  function isPlacedScope(P, scope) {
    var key = String(scope == null ? '' : scope).trim();
    if (P && P.subject === 'physics' && isSeniorBook(key)) return !!P.hasSenior;
    var m = /^([一二三四五六七八九])(年级|[上下])$/.exec(key);
    if (!m) return false;
    if (P && P.subject === 'physics') return !!P.hasJunior;
    return NUM.indexOf(m[1]) <= 6 || !!(P && P.hasJunior);
  }

  /** 目标范围之外的说明：沪教版有初中文件时只剩高中，没有时初中也没收录；沪科技版物理收录初中与高中六册；加载失败说明加载失败。 */
  function beyondNote(P) {
    if (P && P.failed) return failedNote(P);
    if (P && P.version === HUKEJI) return P.hasSenior ? HUKEJI_BEYOND_SENIOR_NOTE : HUKEJI_BEYOND_NOTE;
    return P && P.hasJunior ? BEYOND_JUNIOR_NOTE : BEYOND_PRIMARY_NOTE;
  }

  /**
   * 沪教版整年级 / 整册的目标池。scope 写法同引擎：'三年级' | '三上' | '三下'，年级到九年级；其它写法返回 null。
   * 返回 { ids, volumes, label, empty, reason }：ids 按落点顺序，只含映射里有的、graph 里存在且非 external 的点。
   * 初中文件已加载时，六年级是预备年级（册键「预备上」「预备下」，标签「六年级（预备）」），七至九年级按落点；八下、九下没有教材，空态并说明。
   * 没有初中文件时六年级一律空（reason 说明预备年级），七年级以上返回 null；这里不会去取人教六年级的点。
   */
  function gradeTargets(graph, P, scope, subject) {
    var subj = subject == null || subject === '' ? 'math' : subject;
    if (!P || subj !== P.subject) return null;
    var key = String(scope == null ? '' : scope).trim();
    if (P.subject === 'physics' && isSeniorBook(key)) {
      if (P.failed) return { ids: [], volumes: [key], label: SENIOR_PHYSICS_TITLES[key], empty: true, reason: failedNote(P) };
      if (!P.hasSenior) return null;
      var seniorIds = sortIds(P, Object.keys(P.byId).filter(function (id) {
        var t = graph.byId[id];
        return t && !t.external && P.byId[id].volume === key;
      }));
      return {
        ids: seniorIds, volumes: [key], label: key + '（' + SENIOR_PHYSICS_TITLES[key].split(' · ')[1] + '）',
        empty: !seniorIds.length, reason: seniorIds.length ? '' : emptyNote(P)
      };
    }
    var g = /^([一二三四五六七八九])年级$/.exec(key);
    var v = /^([一二三四五六七八九])([上下])$/.exec(key);
    var m = g || v;
    if (!m) return null;
    var grade = NUM.indexOf(m[1]);
    if (grade > 6 && !P.hasJunior && !P.failed) return null;
    var stage = P.subject === 'physics' || (grade >= 6 && P.hasJunior) ? 'junior' : 'primary';
    var terms = g ? [1, 2] : [v[2] === '上' ? 1 : 2];
    var volumes = terms.map(function (t) { return volumeKey(grade, t, stage, P.subject); });
    var label = g ? (isPrep(stage, grade, P.subject) ? '六年级（预备）' : m[1] + '年级') : volumeTitle(grade, terms[0], stage, P.subject);
    if (P.failed) return { ids: [], volumes: volumes, label: label, empty: true, reason: failedNote(P) };
    if (grade === 6 && !P.hasJunior && P.subject !== 'physics') return { ids: [], volumes: volumes, label: label, empty: true, reason: PREP_NOTE };
    var hit = Object.keys(P.byId).filter(function (id) {
      var t = graph.byId[id];
      return t && !t.external && volumes.indexOf(P.byId[id].volume) >= 0;
    });
    var ids = sortIds(P, hit);
    var reason = ids.length ? '' : P.subject === 'physics' ? emptyNote(P) : grade >= 8 && P.hasJunior ? JUNIOR_MISSING_NOTE : EMPTY_VOLUME_NOTE;
    return { ids: ids, volumes: volumes, label: label, empty: !ids.length, reason: reason };
  }

  /**
   * 把 ids 按沪教册与单元分组：{ volumes: [{ volume, grade, term, title, units: [{ unit, ids }] }], uncovered: [id...] }。
   * 册按年级、学期升序；单元按文件里首次出现的先后；没有落点的点放 uncovered，不进任何册。
   */
  function groupByUnit(P, ids) {
    var sorted = sortIds(P, ids);
    var volumes = [];
    var vMap = Object.create(null);
    var uncovered = [];
    sorted.forEach(function (id) {
      var p = placementOf(P, id);
      if (!p) { uncovered.push(id); return; }
      var v = vMap[p.volume];
      if (!v) {
        v = vMap[p.volume] = { volume: p.volume, stage: p.stage, grade: p.grade, term: p.term, title: volumeTitle(p.grade, p.term, p.stage, P.subject), units: [], _u: Object.create(null) };
        volumes.push(v);
      }
      var u = v._u[p.unit];
      if (!u) { u = v._u[p.unit] = { unit: p.unit, ids: [] }; v.units.push(u); }
      u.ids.push(id);
    });
    volumes.forEach(function (v) { delete v._u; });
    return { volumes: volumes, uncovered: uncovered };
  }

  /** 册次依据说明：映射文件还是草稿时返回「册次依据为草稿」，否则空串。 */
  function draftNote(P) { return P && P.status !== 'reviewed' ? DRAFT_NOTE : ''; }

  return {
    RENJIAO: RENJIAO,
    HUJIAO: HUJIAO,
    HUKEJI: HUKEJI,
    VERSIONS: VERSIONS,
    UNCOVERED: UNCOVERED,
    DRAFT_NOTE: DRAFT_NOTE,
    PREP_NOTE: PREP_NOTE,
    EMPTY_VOLUME_NOTE: EMPTY_VOLUME_NOTE,
    BEYOND_PRIMARY_NOTE: BEYOND_PRIMARY_NOTE,
    BEYOND_JUNIOR_NOTE: BEYOND_JUNIOR_NOTE,
    JUNIOR_MISSING_NOTE: JUNIOR_MISSING_NOTE,
    JUNIOR_HINT: JUNIOR_HINT,
    editionName: editionName,
    failedNote: failedNote,
    emptyNote: emptyNote,
    gradeNote: gradeNote,
    gradeEmptyNote: gradeEmptyNote,
    scopeHint: scopeHint,
    mappingPath: mappingPath,
    buildPlacement: buildPlacement,
    load: load,
    placementOf: placementOf,
    isCovered: isCovered,
    orderKey: orderKey,
    sortIds: sortIds,
    chapterText: chapterText,
    chapterView: chapterView,
    progressPlace: progressPlace,
    filterByProgress: filterByProgress,
    isPrimaryScope: isPrimaryScope,
    isPlacedScope: isPlacedScope,
    beyondNote: beyondNote,
    isPrep: isPrep,
    mergePlacements: mergePlacements,
    gradeTargets: gradeTargets,
    groupByUnit: groupByUnit,
    volumeKey: volumeKey,
    volumeTitle: volumeTitle,
    draftNote: draftNote
  };
});
