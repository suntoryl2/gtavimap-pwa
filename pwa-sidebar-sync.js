/* GTA VI 互动地图 — 侧边栏「全部隐藏 / 全部显示」状态同步补丁
 * ------------------------------------------------------------------
 * 解决的问题（原站逻辑缺陷，已在 1440x900 + 393x852 双尺寸实测确认）：
 *
 *  1. 点「全部隐藏」后，子项（.accordion-child）能正确加删除线并置灰，
 *     但**分组标题行**（.category-accordion-header）仍保留 .active 类，
 *     视觉上不置灰、无删除线 —— 与子项状态自相矛盾。
 *
 *  2. 分组标题行的点击语义被写反：源码里
 *         const c = () => s.some(k => !visible(k));   // 存在隐藏项
 *         const l = () => onToggle(s, !c());          // ← 取反再取反
 *     导致「全部隐藏之后点标题」计算出的目标仍是 false（继续隐藏），
 *     该分组被永久锁死，必须逐个点亮子项才能恢复。
 *
 * 本补丁不修改打包产物（assets/index-DjspRdzV.js），只在它之上做两层修正：
 *   A. 视觉同步 —— 以 DOM 中**真实存在的 .active 类**为唯一事实来源，
 *      反向推导每个标题行应处的状态，用 MutationObserver 跟随任何重渲染。
 *      因此刷新 / 缩放 / 切换语言 / 换 region 之后都不会出现
 *      「删除线消失了但点也没回来」的漂移。
 *   B. 点击语义 —— 标题行点击改为「有隐藏项 → 全开；否则 → 全关」，
 *      并且走叶子项自己的 click 通道，从而复用站点原有的
 *      onCategoryToggle → markerService.updateCategoryVisibility 链路，
 *      保证图层数据同步变更（不是只改 CSS）。
 *
 * 另外：全部隐藏之后单独点亮一项，站点原本就是正确的（只有该项 visible），
 * 本补丁保持该行为，不额外干预。
 */
(function () {
    'use strict';

    if (window.__gtaSidebarSyncInstalled) return;
    window.__gtaSidebarSyncInstalled = true;

    var HEADER_SEL = '.category-accordion-header';
    var GROUP_SEL = '.category-accordion';
    var OFF_CLASS = 'pwa-group-off';
    var LEAF_SEL = '.category-accordion-content > .category-item';

    /* ---------- 工具 ---------- */

    function leavesOf(group) {
        if (!group) return [];
        return Array.prototype.slice
            .call(group.querySelectorAll(':scope > .category-accordion-content > .category-item'))
            .filter(function (el) {
                // 排除嵌套子分组里的项，只取本组直属项
                return el.closest('.category-accordion') === group;
            });
    }

    function isOn(leaf) {
        return leaf.classList.contains('active');
    }

    /* ---------- A. 视觉同步 ---------- */

    var syncing = false;

    /**
     * 以叶子项的 .active 为事实来源，校正每个分组标题行。
     * - 0 个叶子可见 → 标题置灰 + 删除线
     * - 至少 1 个可见 → 标题恢复正常
     */
    var EXCLUDED_ZONE = '#marker-section-easter-eggs, #vehicle-section, #wildlife-section';

    function syncHeaders(root) {
        if (syncing) return;
        syncing = true;
        try {
            var scope = root && root.querySelectorAll ? root : document;
            var groups = Array.prototype.slice.call(scope.querySelectorAll(GROUP_SEL));
            if (scope.matches && scope.matches(GROUP_SEL)) groups.push(scope);

            for (var i = 0; i < groups.length; i++) {
                var group = groups[i];
                var header = group.querySelector(':scope > ' + HEADER_SEL);
                if (!header) continue;

                var leaves = leavesOf(group);
                // 没有叶子项的分组（纯模型列表等）不参与判断
                if (!leaves.length) continue;

                var activeCount = 0;
                for (var j = 0; j < leaves.length; j++) {
                    if (isOn(leaves[j])) activeCount++;
                }

                var wantOn = activeCount > 0;

                // 类名与 aria 一起校正，避免「视觉与语义脱节」
                header.classList.toggle('active', wantOn);
                header.classList.toggle(OFF_CLASS, !wantOn);
                header.setAttribute('aria-pressed', String(wantOn));
            }
        } finally {
            syncing = false;
        }
    }

    /* ---------- B. 点击语义修正 ---------- */

    /**
     * 标题行点击：有隐藏项 → 全部打开；全部已开 → 全部关闭。
     * 必须阻止原监听器继续执行，否则它会在我们之后用错误逻辑再覆盖一遍。
     */
    function onHeaderClickCapture(ev) {
        var header = ev.target && ev.target.closest ? ev.target.closest(HEADER_SEL) : null;
        // 彩蛋 / 载具 / 野生动物 三区由 pwa-sections.js 接管，这里放行
        if (header && header.closest('#marker-section-easter-eggs, #vehicle-section, #wildlife-section')) return;
        if (!header) return;

        // 点标题右侧的折叠箭头是"展开/收起手风琴"，交还原逻辑
        if (ev.target.closest('.category-caret-button')) return;

        var group = header.parentElement;
        if (!group || !group.classList.contains('category-accordion')) return;

        var leaves = leavesOf(group);
        if (!leaves.length) return;

        var activeCount = 0;
        for (var i = 0; i < leaves.length; i++) if (isOn(leaves[i])) activeCount++;

        var action = activeCount === 0 ? 'on' : 'off';

        ev.preventDefault();
        ev.stopPropagation();
        if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();

        // 走叶子项自己的点击通道 → 复用站点原有的图层更新链路
        for (var k = 0; k < leaves.length; k++) {
            var leaf = leaves[k];
            var on = isOn(leaf);
            if (action === 'on' && !on) leaf.click();
            else if (action === 'off' && on) leaf.click();
        }

        // 兜底：某些项点击后会被站点重渲染，等微任务结束后再校一次
        Promise.resolve().then(function () {
            syncHeaders(document);
        });
    }

    document.addEventListener('click', onHeaderClickCapture, true);

    /* ---------- 跟随站点重渲染 ---------- */

    var timer = null;

    function scheduleSync() {
        if (timer) return;
        timer = setTimeout(function () {
            timer = null;
            syncHeaders(document);
        }, 30);
    }

    function startObserver() {
        var sidebar = document.getElementById('sidebar');
        if (!sidebar) return false;
        new MutationObserver(function (records) {
            for (var i = 0; i < records.length; i++) {
                var r = records[i];
                if (r.type === 'attributes') {
                    // 只关心叶子项 active 翻转引起的标题变化
                    if (r.attributeName === 'class' && r.target.classList &&
                        r.target.classList.contains('category-item') &&
                        !r.target.classList.contains('category-accordion-header')) {
                        scheduleSync();
                        return;
                    }
                } else if (r.type === 'childList') {
                    if (r.addedNodes.length || r.removedNodes.length) {
                        scheduleSync();
                        return;
                    }
                }
            }
        }).observe(sidebar, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class']
        });
        return true;
    }

    function boot() {
        syncHeaders(document);
        if (!startObserver()) {
            // 侧栏还没渲染出来，稍后再试
            var tries = 0;
            var t = setInterval(function () {
                if (startObserver() || ++tries > 60) clearInterval(t);
            }, 250);
        }
        // 站点自身的「全部显示 / 全部隐藏」也会重渲染整个列表，一并跟随
        window.addEventListener('load', function () {
            setTimeout(function () { syncHeaders(document); }, 300);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot, { once: true });
    } else {
        boot();
    }
})();

/* ---------- C. 标题行的删除线视觉（复用站点 .category-item 的置灰规则） ---------- */

(function () {
    if (document.getElementById('pwa-sidebar-sync-style')) return;
    var css = document.createElement('style');
    css.id = 'pwa-sidebar-sync-style';
    css.textContent = [
        /* 分组整体置灰时，子项已由站点 .group-disabled 规则处理；
           这里补齐"标题行本身"的删除线与降透明度，与单个分类隐藏时的观感一致。
           站点原规则：.category-item{opacity:.5;color:#999;text-decoration:line-through}
                     .category-item.active{opacity:1;color:#fff;text-decoration:none}
           因 .category-accordion-header 带 text-decoration:none 覆盖，需要更高优先级。 */
        /* 注意：删除线不在此处画。
           文本装饰会沿 DOM 继承，且子元素无法取消继承来的 line-through；
           若在这里给标题行加 line-through，会连图标、计数与折叠箭头一起划掉。
           统一的禁用态（1.5px 删除线 + 0.45 透明度 + #9a9a9a）由 pwa-sections.js
           的 #pwa-sections-style 负责，只作用于 .category-name / .category-count 等文字节点。 */
        '.category-accordion-header.pwa-group-off{',
        '  opacity:.45 !important;',
        '}',
        '.category-accordion-header.pwa-group-off .category-name,',
        '.category-accordion-header.pwa-group-off .category-count{',
        '  color:#9a9a9a !important;',
        '  text-decoration:line-through !important;',
        '  text-decoration-thickness:1.5px !important;',
        '  text-decoration-skip-ink:none !important;',
        '}',
        '.category-accordion-header.pwa-group-off .category-icon,',
        '.category-accordion-header.pwa-group-off .category-caret-button{',
        '  text-decoration:none !important;',
        '}',
        '.category-accordion-header.pwa-group-off:hover .category-name,',
        '.category-accordion-header.pwa-group-off:hover .category-count{',
        '  text-decoration:line-through !important;',
        '}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(css);
})();
