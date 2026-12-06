/* GTA VI 互动地图 — 折叠面板与多级分类联动补丁
 * -------------------------------------------------------------------
 * 修复两组问题（都在 1440x1600 + 393x852 双尺寸实测确认）：
 *
 * 【问题一】「设置 / 自定义 / 导入导出 / 调试」四个面板天生不可折叠。
 *   源码里它们是 <section class="settings-section"><h2 class="menu-section-title">
 *   纯标题 + 一串裸兄弟节点，没有 aria-expanded、没有 .filter-section-caret、
 *   也没有 .filter-section-content 包裹 —— 所以永远整块常驻在列表最底部。
 *   修复：把 <h2> 就地升级成和「地点 / 彩蛋 / 载具」完全相同的
 *   button.menu-section-title.filter-section-header + .filter-section-caret
 *   + .filter-section-content，直接复用站点自带的 0fr→1fr 平滑动画。
 *   这些 section 里没有任何 .category-item，因此「全部隐藏」补丁
 *   （只处理 .category-accordion-header）天然碰不到它们。
 *
 * 【问题二】彩蛋 / 载具 / 野生动物三类多级分类与「全部隐藏」脱节。
 *   - 彩蛋：createMarkerList() 创建 .category-accordion 时漏了
 *     dataset.categoryAccordionKey；且子项 createMarker() 的点击回调
 *     把 boolean（isCategorySuppressed）当函数调用，n?.() 静默失效，
 *     所以 header 与子项点击都毫无反应。此外 updateAllCategoryVisibility
 *     的 !Bu(t) 过滤把 easter_eggs 整组排除，永远不会被「全部隐藏」影响。
 *   - 载具：子项点击正常（每个 model 是独立 category），但
 *     .vehicle-model 的 CSS 写了 text-decoration:none，没有删除线/
 *     置灰，视觉上与「已关闭」无法区分。
 *   - 野生动物：完全独立体系（details + button.wildlife-animal + 单选
 *     selection），根本不在 category 业务里，也没有任何删除线样式。
 *   修复：为三类各写一个适配器，统一走 markerService 的真实数据通道，
 *   并把「全部隐藏 / 全部显示」在两个按钮的 capture 阶段接管一次，
 *   让三类跟着全局状态走。
 */
(function () {
    'use strict';
    if (window.__gtaSectionsInstalled) return;
    window.__gtaSectionsInstalled = true;

    /* ================================================================
     * 0. 与站点通信：拿到内部服务（bundle 已注入 window.__gtaApp）
     * ================================================================ */

    function ms() {
        var app = window.__gtaApp;
        return app && app.mapService ? app.mapService.markerService : null;
    }
    function wildlifeSvc() {
        var app = window.__gtaApp;
        return app && app.mapService ? app.mapService.wildlife : null;
    }
    function numericId(markerKey) {
        var I = window.__gtaAppInternals;
        return I && I.Wl ? I.Wl.getNumericId(markerKey) : null;
    }
    function debugData() {
        var m = ms();
        return m ? m.renderDebugData() : [];
    }
    function catOfMarker(markerKey) {
        var d = debugData();
        for (var i = 0; i < d.length; i++) {
            if (d[i].markers && d[i].markers.some(function (x) { return x.key === markerKey; })) return d[i];
        }
        return null;
    }

    /* ================================================================
     * 1. 设置类面板 → 可折叠（复用站点 .filter-section-* 原生动效）
     * ================================================================ */

    var COLLAPSED_DEFAULT = {};   // sectionId → 是否默认收起

    function upgradeSettingsSection(sec) {
        if (!sec || sec.dataset.pwaFoldable === '1') return;
        var h = null;
        for (var i = 0; i < sec.children.length; i++) {
            var c = sec.children[i];
            if (c.tagName === 'H2' && c.classList.contains('menu-section-title')) { h = c; break; }
        }
        if (!h) return;

        sec.dataset.pwaFoldable = '1';

        // 1) h2 → button.menu-section-title.filter-section-header
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'menu-section-title filter-section-header';
        btn.setAttribute('aria-expanded', 'false');
        // 原样搬运子节点，保住 <span data-i18n>，切换语言时站点仍能更新文案
        while (h.firstChild) btn.appendChild(h.firstChild);
        var caret = document.createElement('span');
        caret.className = 'filter-section-caret';
        caret.setAttribute('aria-hidden', 'true');
        btn.appendChild(caret);
        h.replaceWith(btn);

        // 2) 其余兄弟节点全部包进 .filter-section-content > div
        var content = document.createElement('div');
        content.className = 'filter-section-content';
        var inner = document.createElement('div');
        content.appendChild(inner);
        while (btn.nextSibling) inner.appendChild(btn.nextSibling);
        sec.appendChild(content);

        // 3) 点击切换（只动 aria-expanded，不碰任何 marker 逻辑）
        btn.addEventListener('click', function () {
            var open = btn.getAttribute('aria-expanded') === 'true';
            btn.setAttribute('aria-expanded', String(!open));
        });
    }

    function upgradeAllSettingsSections(root) {
        var list = (root || document).querySelectorAll('section.settings-section');
        for (var i = 0; i < list.length; i++) upgradeSettingsSection(list[i]);
    }

    /* ================================================================
     * 2. 彩蛋（easter_eggs）适配器
     *    子项是 marker 级（data-marker-key），点击回调在源码里是坏的，
     *    所以这里自己维护状态并直接驱动 markerService。
     * ================================================================ */

    /* 权威状态：markerKey -> 是否启用（缺省 = true，即站点默认全开） */
    var easterLeafOn = new Map();

    function easterGroups() {
        var root = document.getElementById('marker-section-easter-eggs');
        return root ? Array.prototype.slice.call(root.querySelectorAll('.category-accordion')) : [];
    }

    function easterLeavesOf(group) {
        if (!group) return [];
        return Array.prototype.slice.call(group.querySelectorAll('.accordion-child'))
            .filter(function (el) { return el.closest('.category-accordion') === group; });
    }

    function easterHeaderCatKey(group) {
        var h = group.querySelector(':scope > .category-accordion-header');
        return h && h.dataset ? h.dataset.categoryKey || null : null;
    }

    /** 首次进入时以站点真实状态为初值（站点默认全开），避免补丁把默认态抹平 */
    var easterAdopted = false;
    function adoptEasterState() {
        if (easterAdopted) return;
        var groups = easterGroups();
        if (!groups.length) return;
        easterAdopted = true;
        groups.forEach(function (g) {
            easterLeavesOf(g).forEach(function (l) {
                var mk = l.dataset.markerKey;
                if (mk) easterLeafOn.set(mk, l.classList.contains('active'));
            });
        });
    }

    function easterLeafWant(mk) {
        var v = easterLeafOn.get(mk);
        return v === undefined ? true : v;
    }

    function setEasterLeaf(mk, on) { if (mk) easterLeafOn.set(mk, !!on); }

    function setEasterGroup(group, on) {
        easterLeavesOf(group).forEach(function (l) { setEasterLeaf(l.dataset.markerKey, on); });
    }

    /** 把 DOM 的删除线 / 置灰与 easterLeafOn 对齐 */
    function paintEaster() {
        adoptEasterState();
        var groups = easterGroups();
        for (var i = 0; i < groups.length; i++) {
            var g = groups[i];
            var leaves = easterLeavesOf(g);
            var any = false;
            for (var j = 0; j < leaves.length; j++) {
                var leaf = leaves[j];
                var mk = leaf.dataset.markerKey;
                var on = mk ? easterLeafWant(mk) : leaf.classList.contains('active');
                leaf.classList.toggle('active', on);
                leaf.setAttribute('aria-pressed', String(on));
                if (on) any = true;
            }
            var h = g.querySelector(':scope > .category-accordion-header');
            if (h) {
                h.classList.toggle('active', any);
                h.classList.toggle('pwa-group-off', !any);
                h.setAttribute('aria-pressed', String(any));
            }
            g.classList.toggle('group-disabled', !any);
        }
    }

    /** 只推地图，不改 DOM —— 供 idle / moveend 重放 */
    function applyEasterMapOnly() {
        var m = ms();
        if (!m) return;
        easterGroups().forEach(function (g) {
            var cat = easterHeaderCatKey(g);
            if (!cat) return;
            var wantAny = easterLeavesOf(g).some(function (l) {
                return l.dataset.markerKey ? easterLeafWant(l.dataset.markerKey) : true;
            });
            try { m.updateCategoryVisibility(cat, wantAny); } catch (e) { /* 忽略 */ }
        });

        // marker 级精确控制：只显示 want=true 的彩蛋标点
        var hide = [];
        debugData().forEach(function (cat) {
            if (cat.group !== 'easter_eggs') return;
            (cat.markers || []).forEach(function (mk) {
                if (!easterLeafWant(mk.key)) {
                    var id = numericId(mk.key);
                    if (id !== null) hide.push(id);
                }
            });
        });
        try {
            m.visibility.clearHiddenIds();
            if (hide.length) m.visibility.hideIds(hide);
            m.applyFilters();
        } catch (e) { /* 忽略 */ }
    }

    function reapplyEasterPin() { applyEasterMapOnly(); }

    /* 点亮某个彩蛋后：复用站点自身的定位链路（easeTo + openDetails）。
     * 坐标来源 = Jl.create(category, marker).geometry.coordinates
     * 缩放 = max(当前 zoom, 11)，上限 getMaxZoom()（与站点其他定位跳转一致）
     * 注意 selectSearchResult 内部会 clearSpiderfy() -> clearHiddenIds()，
     * 所以定位完成后必须重放一次 applyEasterMapOnly()，把其他彩蛋的隐藏恢复。 */
    function focusEasterMarker(markerKey) {
        var m = ms();
        var app = window.__gtaApp;
        var map = app && app.mapService ? app.mapService.map : null;
        if (!m || !map || !markerKey) return;
        var ok = false;
        try {
            if (typeof m.selectSearchResult === 'function') ok = !!m.selectSearchResult(markerKey);
        } catch (e) { ok = false; }
        if (ok) {
            // 站点已完成 easeTo + openDetails；恢复被 clearHiddenIds 冲掉的隐藏集合
            setTimeout(applyEasterMapOnly, 0);
            setTimeout(applyEasterMapOnly, 420);
            return;
        }
        // 兜底：站点链路不可用时自己飞
        var I = window.__gtaAppInternals || {};
        var cat = catOfMarker(markerKey);
        if (!cat || !I.Jl) return;
        var mk = null;
        (cat.markers || []).forEach(function (x) { if (x.key === markerKey) mk = x; });
        if (!mk) return;
        var feat = null;
        try { feat = I.Jl.create(cat, mk); } catch (e) { return; }
        if (!feat || !feat.geometry) return;
        var ll = feat.geometry.coordinates;
        (function () {
            var z = Math.min(map.getMaxZoom(), Math.max(map.getZoom(), 11));
            try { map.easeTo({ center: [ll[0], ll[1]], zoom: z, duration: 600 }); } catch (e) { }
            try { m.openDetails(feat, map.getCenter()); } catch (e) { }
        })();
        setTimeout(applyEasterMapOnly, 420);
    }

    /** 把 easterLeafOn 推给地图 + 刷新 DOM */
    function applyEaster() {
        applyEasterMapOnly();
        paintEaster();
    }

    /* ================================================================
     * 3. 载具（vehicle class / model）适配器
     *    子项点击本身正常，只补「整类开关」与视觉一致性。
     * ================================================================ */

    function vehicleClasses() {
        var root = document.getElementById('vehicle-section');
        return root ? Array.prototype.slice.call(root.querySelectorAll('.vehicle-class')) : [];
    }

    /* 自维护的载具开启集合：站点重建 DOM 时 FFe.states 会丢失，这里作为权威来源 */
    var vehicleOn = new Set();
    var vehicleAdopted = false;

    function adoptVehicleState() {
        if (vehicleAdopted) return;
        var models = document.querySelectorAll('#vehicle-section .vehicle-model');
        if (!models.length) return;
        vehicleAdopted = true;
        for (var i = 0; i < models.length; i++) {
            if (models[i].classList.contains('active') && models[i].dataset.categoryKey) {
                vehicleOn.add(models[i].dataset.categoryKey);
            }
        }
    }

    function paintVehiclesDom() {
        adoptVehicleState();
        var classes = vehicleClasses();
        for (var i = 0; i < classes.length; i++) {
            var vc = classes[i];
            var models = Array.prototype.slice.call(vc.querySelectorAll('.vehicle-model'));
            var on = 0;
            for (var j = 0; j < models.length; j++) {
                var el = models[j];
                var key = el.dataset.categoryKey;
                if (!key) continue;
                var want = vehicleOn.has(key);
                if (el.classList.contains('active') !== want) {
                    el.classList.toggle('active', want);
                    el.setAttribute('aria-pressed', String(want));
                }
                if (want) on++;
            }
            var summary = vc.querySelector('summary');
            if (summary) {
                summary.classList.toggle('pwa-group-off', models.length > 0 && on === 0);
                summary.classList.toggle('pwa-group-on', on > 0);
            }
        }
    }

    /* ----------------------------------------------------------------
     * 载具可见性：站点对「载具生成点类分类」是单选语义
     *   Gu.setCategoryVisible(e,t) 中 isVehicleSpawn(e) 为真时只写单个
     *   Z.setActiveVehicle(e)，后一个必然顶掉前一个；
     *   Gu.getLayerFilters() 也只 push 这一个 activeVehicle。
     * 因此 vehicleOn 里的多个 key 靠站点 API 无法同时生效 ——
     * 这里接管标记图层的 filter，把「当前可见分类 ∪ vehicleOn」
     * 作为 category 白名单重算。
     * ---------------------------------------------------------------- */
    var LAYER_MARKER = 'unclustered-point';
    var LAYER_SPIDER = 'spider-layer';

    function computeVehicleFilters() {
        var m = ms();
        if (!m || !m.visibility) return null;
        var vis = m.visibility;
        var supp = vis.suppressedCategories || new Set();
        var cats = [];
        var seen = Object.create(null);
        var visible = Array.from(vis.visibleCategories || []);
        var i;
        for (i = 0; i < visible.length; i++) {
            if (supp.has(visible[i]) || seen[visible[i]]) continue;
            seen[visible[i]] = 1;
            cats.push(visible[i]);
        }
        vehicleOn.forEach(function (k) {
            if (supp.has(k) || seen[k]) return;
            seen[k] = 1;
            cats.push(k);
        });
        // 站点自己维护的 activeVehicle 也并入
        try {
            var z = window.__gtaAppInternals;
            var active = z && z.Z && typeof z.Z.getActiveVehicle === 'function' ? z.Z.getActiveVehicle() : null;
            if (active && !supp.has(active) && !seen[active]) { seen[active] = 1; cats.push(active); }
        } catch (e) { /* 忽略 */ }

        var hidden = vis.hiddenIds || [];
        var search = vis.searchIds === undefined ? null : vis.searchIds;
        var catFilter = ['in', ['get', 'category'], ['literal', cats]];
        var hiddenFilter = hidden.length > 0 ? ['!', ['in', ['id'], ['literal', hidden]]] : ['all'];
        var searchFilter = search === null
            ? ['all']
            : (search.length ? ['match', ['id'], search, true, false] : ['in', ['id'], ['literal', []]]);
        var f = {};
        f[LAYER_MARKER] = ['all', catFilter, hiddenFilter, searchFilter];
        f[LAYER_SPIDER] = ['all', catFilter, searchFilter];
        return f;
    }

    /** 直接 setFilter，绕开站点 applyFilters（避免与其自身重算互相覆盖） */
    function applyVehiclesFilter() {
        var m = ms();
        var f = computeVehicleFilters();
        if (!m || !f || !m.map) return;
        try {
            if (m.map.getLayer(LAYER_MARKER)) m.map.setFilter(LAYER_MARKER, f[LAYER_MARKER]);
            if (m.map.getLayer(LAYER_SPIDER)) m.map.setFilter(LAYER_SPIDER, f[LAYER_SPIDER]);
        } catch (e) { /* 忽略 */ }
    }

    /* 站点每次 applyFilters 都会把 filter 重置成单选结果，
       这里包一层：站点重设后再补一次载具并集。 */
    function installVehiclesFilterHook() {
        var m = ms();
        if (!m || m.__pwaVehHook || typeof m.applyFilters !== 'function') return;
        m.__pwaVehHook = true;
        m.__pwaVehOrigApplyFilters = m.applyFilters;
        m.applyFilters = function () {
            var r;
            try { r = m.__pwaVehOrigApplyFilters.apply(this, arguments); } catch (e) { /* 忽略 */ }
            try { if (vehicleAdopted) applyVehiclesFilter(); } catch (e) { /* 忽略 */ }
            return r;
        };
    }

    /** 把 vehicleOn 同步给数据层并重算标记图层 filter */
    function pushVehiclesBatch() {
        var m = ms();
        if (!m) return;
        installVehiclesFilterHook();
        var all = [];
        var models = document.querySelectorAll('#vehicle-section .vehicle-model');
        for (var i = 0; i < models.length; i++) {
            var k = models[i].dataset.categoryKey;
            if (k) all.push(k);
        }
        var onKeys = all.filter(function (k) { return vehicleOn.has(k); });
        try {
            if (onKeys.length && m.visibility.setCategoriesSuppressed) {
                m.visibility.setCategoriesSuppressed(onKeys, false);
            }
        } catch (e) { /* 忽略 */ }
        applyVehiclesFilter();
    }

    function paintVehicles() {
        paintVehiclesDom();
        pushVehiclesBatch();
        // 数据层推送会触发侧栏整表重建，重建后再校正一次 DOM
        setTimeout(paintVehiclesDom, 0);
        setTimeout(paintVehiclesDom, 120);
        setTimeout(paintVehiclesDom, 420);
    }

    function setVehicleClass(vc, want) {
        var models = Array.prototype.slice.call(vc.querySelectorAll('.vehicle-model'));
        for (var i = 0; i < models.length; i++) {
            var key = models[i].dataset.categoryKey;
            if (!key) continue;
            if (want) vehicleOn.add(key); else vehicleOn.delete(key);
        }
        paintVehicles();
    }

    /* ================================================================
     * 4. 野生动物（wildlife）适配器
     *    独立单选体系，用 selectSpecies 驱动；视觉补删除线。
     * ================================================================ */

    function wildlifeList() { return document.getElementById('wildlife-species-list'); }

    /* 权威状态：speciesKey 集合（多选） */
    var wildlifeSel = new Set();
    var wildlifeCache = new Map();
    /* 用独立图层 id，彻底避开站点 SFe.update() 的 setLayoutProperty('none') 与 setData 覆盖 */
    var WILD_DIST = 'pwa-wildlife-heat';
    var WILD_MARK = 'pwa-wildlife-points';

    function i9(p) {
        var I = window.__gtaAppInternals;
        if (!I || !I.I9) return null;
        try { return I.I9(p); } catch (e) { return null; }
    }

    function ensureWildlifeLayers(map) {
        var before = map.getLayer('unclustered-point') ? 'unclustered-point' : undefined;
        var empty = { type: 'FeatureCollection', features: [] };
        if (!map.getSource(WILD_DIST)) {
            map.addSource(WILD_DIST, { type: 'geojson', data: empty });
        }
        if (!map.getLayer(WILD_DIST)) {
            map.addLayer({
                id: WILD_DIST, type: 'heatmap', source: WILD_DIST,
                paint: {
                    'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 8, 5, 12, 18, 16, 32],
                    'heatmap-opacity': 0.55,
                    'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'],
                        0, 'rgba(68,135,165,0)', 0.3, '#78c3cf', 0.65, '#e2b6d5', 1, '#f4a0ca']
                }
            }, before);
        }
        if (!map.getSource(WILD_MARK)) {
            map.addSource(WILD_MARK, { type: 'geojson', data: empty });
        }
        if (!map.getLayer(WILD_MARK)) {
            map.addLayer({
                id: WILD_MARK, type: 'circle', source: WILD_MARK,
                paint: {
                    'circle-radius': 3,
                    'circle-pitch-scale': 'viewport',
                    'circle-color': '#f4a0ca',
                    'circle-opacity': 0.85,
                    'circle-stroke-color': '#211c35',
                    'circle-stroke-width': 1
                }
            }, before);
        }
    }

    function loadSpecies(key) {
        if (wildlifeCache.has(key)) return Promise.resolve(wildlifeCache.get(key));
        return fetch('./data/gtavi/wildlife/' + key + '.json')
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) {
                var pos = j && Array.isArray(j.positions) ? j.positions : null;
                wildlifeCache.set(key, pos);
                return pos;
            })
            .catch(function () { wildlifeCache.set(key, null); return null; });
    }

    function setWildlifeData(map, feats) {
        var fc = { type: 'FeatureCollection', features: feats };
        try {
            if (map.getSource(WILD_DIST)) map.getSource(WILD_DIST).setData(fc);
            if (map.getSource(WILD_MARK)) map.getSource(WILD_MARK).setData(fc);
            var vis = feats.length ? 'visible' : 'none';
            if (map.getLayer(WILD_DIST)) map.setLayoutProperty(WILD_DIST, 'visibility', vis);
            if (map.getLayer(WILD_MARK)) map.setLayoutProperty(WILD_MARK, 'visibility', vis);
        } catch (e) { /* 忽略 */ }
    }

    function paintWildlife() {
        var list = wildlifeList();
        if (!list) return;
        var animals = list.querySelectorAll('.wildlife-animal');
        for (var i = 0; i < animals.length; i++) {
            var b = animals[i];
            var on = wildlifeSel.has(b.dataset.species);
            b.classList.toggle('is-active', on);
            b.setAttribute('aria-pressed', String(on));
            b.classList.toggle('pwa-off', !on);
        }
        var groups = list.querySelectorAll('.wildlife-group');
        for (var g = 0; g < groups.length; g++) {
            var grp = groups[g];
            var any = grp.querySelector('.wildlife-animal.is-active');
            var sum = grp.querySelector('summary');
            if (sum) sum.classList.toggle('pwa-group-off', !any);
        }
        var st = document.getElementById('wildlife-status');
        if (st) st.textContent = wildlifeSel.size ? '已选 ' + wildlifeSel.size + ' 项' : '';
    }

    /** 多选：把所有已选物种的坐标合并成一份 FeatureCollection */
    function applyWildlife() {
        var app = window.__gtaApp;
        var map = app && app.mapService && app.mapService.map;
        if (!map) return;
        ensureWildlifeLayers(map);
        var keys = Array.from(wildlifeSel);
        if (!keys.length) { setWildlifeData(map, []); paintWildlife(); return; }
        Promise.all(keys.map(loadSpecies)).then(function (lists) {
            var feats = [];
            for (var i = 0; i < lists.length; i++) {
                var arr = lists[i];
                if (!arr) continue;
                for (var j = 0; j < arr.length; j++) {
                    var ll = i9(arr[j]);
                    if (!ll) continue;
                    feats.push({
                        type: 'Feature',
                        properties: { sampleIndex: j, z: arr[j][2] },
                        geometry: { type: 'Point', coordinates: ll }
                    });
                }
            }
            setWildlifeData(map, feats);
        });
        paintWildlife();
    }

    function toggleWildlife(key) {
        if (!key) return;
        if (wildlifeSel.has(key)) wildlifeSel.delete(key); else wildlifeSel.add(key);
        // 站点自身的 selection 只支持单选，这里同步成「最后点的那个」以免状态文本冲突
        applyWildlife();
    }

    /* ================================================================
     * 5. 「全部隐藏 / 全部显示」接管：把三类一起带上
     * ================================================================ */

    function hideAllExtras() {
        // 彩蛋：逐个 marker 全部关闭（不再用「全局开关」，保证单项可独立恢复）
        easterGroups().forEach(function (g) { setEasterGroup(g, false); });
        applyEaster();

        // 载具：所有 class 关掉
        vehicleClasses().forEach(function (vc) { setVehicleClass(vc, false); });
        paintVehicles();

        // 野生动物：清空多选，撤掉自建图层数据
        wildlifeSel.clear();
        applyWildlife();
    }

    function showAllExtras() {
        easterGroups().forEach(function (g) { setEasterGroup(g, true); });
        applyEaster();

        // 载具与站点默认一致：默认全关（站点 updateAllCategoryVisibility 用
        // !isVehicleSpawn(key) 把全部载具 model 排除在「全部显示」之外）
        vehicleOn.clear();
        paintVehicles();
        // 野生动物站点默认无选中，保持空
        wildlifeSel.clear();
        applyWildlife();
    }

    document.addEventListener('click', function (ev) {
        var t = ev.target;
        if (!t || !t.closest) return;
        if (t.closest('#hide-all-categories')) {
            // 等站点自己跑完 updateAllCategoryVisibility，再补三块
            setTimeout(hideAllExtras, 0);
            setTimeout(hideAllExtras, 160);
        } else if (t.closest('#show-all-categories')) {
            setTimeout(showAllExtras, 0);
            setTimeout(showAllExtras, 160);
        }
    }, true);

    /* ================================================================
     * 6. 三类区域的点击接管
     * ================================================================ */

    document.addEventListener('click', function (ev) {
        var t = ev.target;
        if (!t || !t.closest) return;

        /* ---- 彩蛋标题行：保持原生「展开 / 折叠」，Alt+点击才是整类开关 ---- */
        var eh = t.closest('#marker-section-easter-eggs .category-accordion-header');
        if (eh) {
            if (t.closest('.category-caret-button')) return;   // 箭头自身点击，交还原生逻辑
            var group = eh.parentElement;
            var cat = easterHeaderCatKey(group);
            if (!cat) return;

            if (ev.altKey) {
                // Alt+点击：整类开 / 关（进阶用法，不干扰常规交互）
                ev.preventDefault();
                ev.stopPropagation();
                if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
                var leaves0 = easterLeavesOf(group);
                var anyOn = leaves0.some(function (l) {
                    var k = l.dataset.markerKey;
                    return k ? easterLeafWant(k) : l.classList.contains('active');
                });
                setEasterGroup(group, !anyOn);
                applyEaster();
                return;
            }

            // 普通点击：交还原生的 caret 逻辑做展开 / 折叠
            var caret = eh.querySelector('.category-caret-button');
            if (caret) {
                ev.preventDefault();
                ev.stopPropagation();
                if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
                caret.click();
            }
            return;
        }

        /* ---- 彩蛋子项（marker 级） ---- */
        var ec = t.closest('#marker-section-easter-eggs .accordion-child');
        if (ec) {
            var mk = ec.dataset.markerKey;
            if (!mk) return;
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();

            // 只切换这一个 marker，完全独立，不影响同分类其他子项
            var wasOn = easterLeafWant(mk);
            setEasterLeaf(mk, !wasOn);
            applyEaster();
            // 点亮时：镜头飞过去 + 打开详情弹窗；取消选中时不动镜头
            if (!wasOn) focusEasterMarker(mk);
            return;
        }

        /* ---- 载具 class 标题（<summary>） ---- */
        var vs = t.closest('#vehicle-section .vehicle-class > details > summary');
        if (vs) {
            // 只做「整类开关」——展开/收起仍由 <details> 原生行为负责
            var vc = vs.closest('.vehicle-class');
            if (!vc) return;
            if (!ev.altKey) return;   // 普通点击保持原生展开，不抢
            var models = Array.prototype.slice.call(vc.querySelectorAll('.vehicle-model'));
            var anyModelOn = models.some(function (m) { return m.classList.contains('active'); });
            setVehicleClass(vc, !anyModelOn);
            paintVehicles();
            return;
        }

        /* ---- 载具 model：完全接管 ----
         * 不能让站点自己处理：它的 FFe 点击会调 updateCategoryVisibility，
         * 而 Gu.setCategoryVisible 对 vehicleSpawn 类只写单个 activeVehicle，
         * 并通过 syncCategoryVisibility 把上一个 active 的 DOM 状态清掉，
         * 结果就是「后点的顶掉先点的」。这里改为自行维护 vehicleOn，
         * 直接从事件里拿目标元素，不依赖站点后续的 DOM 重建。 */
        var vmo = t.closest('#vehicle-section .vehicle-model');
        if (vmo) {
            var vk = vmo.dataset.categoryKey;
            if (!vk) return;
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();

            adoptVehicleState();
            if (vehicleOn.has(vk)) vehicleOn.delete(vk); else vehicleOn.add(vk);
            paintVehiclesDom();
            pushVehiclesBatch();
            // 站点可能因其它原因重建侧栏，重建后再校正一次 DOM
            setTimeout(paintVehiclesDom, 0);
            setTimeout(paintVehiclesDom, 160);
            setTimeout(paintVehiclesDom, 500);
            return;
        }

        /* ---- 野生动物：多选 toggle，完全接管（站点自身是单选） ---- */
        var wa = t.closest('.wildlife-animal');
        if (wa) {
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
            toggleWildlife(wa.dataset.species);
            return;
        }
    }, true);

    /* ================================================================
     * 7. 跟随站点重渲染：任何列表重建后重新应用
     * ================================================================ */

    var pending = null;
    function schedule() {
        if (pending) return;
        pending = setTimeout(function () {
            pending = null;
            upgradeAllSettingsSections(document);
            paintEaster();
            paintVehicles();
            paintWildlife();
        }, 40);
    }

    function observe() {
        var sidebar = document.getElementById('sidebar');
        if (!sidebar) return false;
        new MutationObserver(function (records) {
            for (var i = 0; i < records.length; i++) {
                var r = records[i];
                if (r.type === 'childList' && (r.addedNodes.length || r.removedNodes.length)) { schedule(); return; }
            }
        }).observe(sidebar, { childList: true, subtree: true });
        return true;
    }

    /* ----------------------------------------------------------------
     * 画布尺寸重算：iOS standalone 下底部安全区会让 100vh 与初始
     * 画布高度不一致，瓦片最底部约 34px 不绘制。这里在加载完成、
     * 视口变化、方向变化后各补一次 resize。
     * maplibre 对应 Leaflet 的 invalidateSize() 是 map.resize()。
     * ---------------------------------------------------------------- */
    function forceMapResize(map) {
        if (!map || map.__pwaResized) return;
        try { map.resize(); map.__pwaResized = 0; } catch (e) { /* ignore */ }
        var n = 0;
        var t = setInterval(function () {
            try { map.resize(); } catch (e) { /* ignore */ }
            if (++n >= 6) clearInterval(t);
        }, 150);   /* 150ms × 6 ≈ 900ms，覆盖 iOS 收起地址栏的动画 */
    }

    function installResizeFix(map) {
        if (!map || map.__pwaResizeInstalled) return;
        map.__pwaResizeInstalled = true;
        var run = function () {
            setTimeout(function () { try { map.resize(); } catch (e) {} }, 120);
            setTimeout(function () { try { map.resize(); } catch (e) {} }, 350);
        };
        forceMapResize(map);
        window.addEventListener('resize', run);
        window.addEventListener('orientationchange', function () {
            setTimeout(run, 260);
        });
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', run);
        }
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) run();
        });
    }

    function boot() {
        upgradeAllSettingsSections(document);
        // 站点渲染是异步的，三轮兜底
        [120, 600, 1600, 3200].forEach(function (d) {
            setTimeout(function () {
                upgradeAllSettingsSections(document);
                paintEaster();
                paintVehicles();
                paintWildlife();
            }, d);
        });
        if (!observe()) {
            var n = 0;
            var t = setInterval(function () {
                if (observe() || ++n > 80) clearInterval(t);
            }, 250);
        }
        // 语言切换后文案由站点刷新，结构无需重建
        window.addEventListener('load', schedule);

        // 缩放 / 平移 / spiderfy 之后重放 pin 的精确隐藏
        var tries = 0;
        var hook = setInterval(function () {
            var app = window.__gtaApp;
            var map = app && app.mapService && app.mapService.map;
            if (map && map.on) {
                map.on('idle', reapplyEasterPin);
                map.on('moveend', reapplyEasterPin);
                installResizeFix(map);
                clearInterval(hook);
            } else if (++tries > 80) clearInterval(hook);
        }, 250);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }

    /* ================================================================
     * 8. 样式：删除线 / 置灰（与站点 .category-item 的隐藏观感一致）
     * ================================================================ */

    if (!document.getElementById('pwa-sections-style')) {
        var css = document.createElement('style');
        css.id = 'pwa-sections-style';
        css.textContent = [
            /* --- 侧边栏底部的广告占位：去掉上边框与深色底，避免「导入/导出」下方多余横线 --- */
            '#sidebar .sidebar-ad, .sidebar .sidebar-ad, aside.sidebar > .container-ad-responsivo{',
            '  display:none !important;',
            '  height:0 !important;',
            '  min-height:0 !important;',
            '  padding:0 !important;',
            '  margin:0 !important;',
            '  border:0 !important;',
            '  background:transparent !important;',
            '  box-shadow:none !important;',
            '}',
            '#sidebar ins.adsbygoogle{',
            '  display:none !important;',
            '  height:0 !important;',
            '}',
            /* --- 侧边栏高度随视口自适应（含移动端地址栏收放）--- */
            '.sidebar{',
            '  height:100vh;',
            '  height:100dvh;',
            '  max-height:100dvh;',
            '  display:flex;',
            '  flex-direction:column;',
            '  overflow:hidden;',
            '  padding-bottom:var(--sab, env(safe-area-inset-bottom, 0px));',
            '  box-sizing:border-box;',
            '}',
            '.sidebar-header{',
            '  padding-top:calc(6px + var(--sat, env(safe-area-inset-top, 0px)));',
            '  box-sizing:border-box;',
            '}',
            '.sidebar > .sidebar-content{',
            '  flex:1 1 auto;',
            '  min-height:0;',
            '  overflow-y:auto;',
            '  padding-bottom:calc(18px + var(--sab, env(safe-area-inset-bottom, 0px))) !important;',
            '}',
            '.sidebar .settings-section:last-of-type{',
            '  border-bottom:0 !important;',
            '  margin-bottom:0 !important;',
            '  padding-bottom:0 !important;',
            '}',

            /* --- 设置类面板：标题按钮与原生 filter-section 完全一致 --- */
            '.settings-section > .menu-section-title.filter-section-header{',
            '  cursor:pointer;width:100%;border:0;margin:14px 0 6px;',
            '}',
            '.settings-section > .filter-section-content{',
            '  display:grid;',
            '}',

            /* ===== 统一禁用态规范（v21）=====
               目标：全站所有分类/子项/分组在隐藏状态下，
               删除线只画在「文字」上（1.5px），不划过图标与折叠箭头；
               透明度、灰度、线宽、线色全部走同一组变量。 */
            ':root{',
            '  --pwa-off-op: .45;',
            '  --pwa-off-color: #9a9a9a;',
            '  --pwa-strike-w: 1.5px;',
            '}',

            /* 1) 容器自身不再画线，交给文字节点，避免整行贯穿 */
            '.category-item,',
            '.category-item.accordion-child,',
            '.category-accordion-header,',
            '.vehicle-class .category-item.vehicle-model,',
            '.wildlife-section .wildlife-animal,',
            '.wildlife-section summary,',
            '#vehicle-section summary,',
            '.category-info,',
            '.category-name,',
            '.category-count,',
            '.wildlife-animal-name,',
            '.wildlife-animal-count{',
            '  text-decoration:none !important;',
            '}',

            /* 2) 统一文字删除线：命中的都是纯文字节点 */
            '.category-item:not(.active) > .category-info > .category-name,',
            '.category-item:not(.active) > .category-info > .category-count,',
            '.category-accordion-header.pwa-group-off > .category-info > .category-name,',
            '.category-accordion-header.pwa-group-off > .category-info > .category-count,',
            '#vehicle-section .vehicle-model:not(.active) > .category-info > .category-name,',
            '#vehicle-section .vehicle-model:not(.active) > .category-info > .category-count,',
            '.wildlife-section .wildlife-animal:not(.is-active) > .wildlife-animal-name,',
            '.wildlife-section .wildlife-animal:not(.is-active) > .wildlife-animal-count,',
            '.wildlife-section .wildlife-group > summary.pwa-group-off,',
            '#vehicle-section .vehicle-class > details > summary.pwa-group-off{',
            '  text-decoration:line-through !important;',
            '  text-decoration-thickness:var(--pwa-strike-w) !important;',
            '  text-decoration-color:currentColor !important;',
            '  text-decoration-skip-ink:none !important;',
            '  color:var(--pwa-off-color) !important;',
            '  opacity:var(--pwa-off-op) !important;',
            '}',

            /* 3) 选中（启用）态：无条件恢复正常观感，压过站点的 group-disabled */
            '.category-item.active,',
            '.category-item.active > .category-info > .category-name,',
            '.category-item.active > .category-info > .category-count{',
            '  text-decoration:none !important;',
            '  color:#fff !important;',
            '}',
            '.category-item.active{ opacity:1 !important; }',
            '.category-accordion .accordion-child.active{',
            '  opacity:1 !important;',
            '  text-decoration:none !important;',
            '}',

            /* 4) 未启用行的整体压暗（含图标），与文字线宽无关，保持视觉一致 */
            '.category-item:not(.active),',
            '#vehicle-section .vehicle-model:not(.active){',
            '  opacity:var(--pwa-off-op) !important;',
            '}',
            '.category-item.active{ opacity:1 !important; }',
            '.wildlife-section .wildlife-animal:not(.is-active){ opacity:var(--pwa-off-op) !important; }',
            '.wildlife-section .wildlife-animal.is-active{ opacity:1 !important; }',
            '.wildlife-section .wildlife-group > summary.pwa-group-off,',
            '#vehicle-section .vehicle-class > details > summary.pwa-group-off{',
            '  opacity:var(--pwa-off-op) !important;',
            '}',

            /* 5) 折叠箭头永远保持可点、不参与删除线 */
            '.category-caret-button,',
            '.category-caret,',
            '.filter-section-caret,',
            'summary::-webkit-details-marker{',
            '  text-decoration:none !important;',
            '  opacity:1 !important;',
            '}',
            '.category-accordion-header .category-caret-button{ pointer-events:auto !important; }',

        ].join('\n');
        (document.head || document.documentElement).appendChild(css);
    }
})();
