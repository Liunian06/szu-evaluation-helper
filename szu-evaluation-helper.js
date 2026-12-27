// ==UserScript==
// @name         SZU一键全自动评教助手
// @namespace    https://github.com/Liunian06/szu-evaluation-helper
// @version      11.1
// @description  【新版适配】支持思政阅读须知、测评建议弹窗、提交停留门禁、正式提交确认弹窗、多题型（单选/多选/文本/下拉/附属题）、滑条版式、列表直达详情页；点击采用多策略派发并校验结果，避免 jQuery 委托收不到事件。
// @author       流年.
// @match        https://jxpj.szu.edu.cn/education-jxcp-weixin-html*/Student/Student2/index.html*
// @match        https://jxpj.szu.edu.cn/education-jxcp-weixin-html*/Student/Result2/Result.html*
// @grant        GM_addStyle
// @grant        unsafeWindow
// @run-at       document-start
// @license      MIT
// ==/UserScript==

(function () {
    'use strict';

    /* ============================ 全局配置 ============================ */

    const CFG = {
        AUTO_KEY: 'SZU_AUTO_EVALUATION_MODE',
        FAIL_KEY: 'SZU_FAILED_COURSES',
        ALERT_KEY: 'SZU_LAST_ALERT',
        ALERT_SEQ_KEY: 'SZU_ALERT_SEQ',
        ADVICE_TEXT: '无',
        TEXT_ANSWER: '无',
        MAX_FAIL_PER_COURSE: 2,
        QUESTION_TIMEOUT: 25000,
        SUBMIT_GATE_TIMEOUT: 180000,
        POLL: 200,
        GITHUB_URL: 'https://github.com/Liunian06/szu-evaluation-helper',
    };

    /* ============================ 基础工具 ============================ */

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const $ = (sel, root) => (root || document).querySelector(sel);
    const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));
    const textOf = (el) => (el && el.textContent ? el.textContent.replace(/\s+/g, ' ').trim() : '');

    const store = {
        get(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
        set(k, v) { try { sessionStorage.setItem(k, String(v)); } catch (e) { /* ignore */ } },
        del(k) { try { sessionStorage.removeItem(k); } catch (e) { /* ignore */ } },
        json(k, dft) {
            try {
                const v = JSON.parse(sessionStorage.getItem(k));
                return v === null || typeof v === 'undefined' ? dft : v;
            } catch (e) { return dft; }
        },
    };

    const isAutoMode = () => store.get(CFG.AUTO_KEY) === 'true';

    function fire(el, type, detail) {
        if (!el) return false;
        let ev;
        if (type === 'change' || type === 'input' || type === 'keyup') {
            ev = new Event(type, { bubbles: true });
        } else {
            ev = new MouseEvent(type, { bubbles: true, cancelable: true, view: window });
        }
        el.dispatchEvent(ev);
        return true;
    }

    // 点击策略：0=原生 click（最贴近真实用户，同时触发 addEventListener 与 jQuery 委托）
    //           1=合成 MouseEvent  2=jQuery trigger  3=指针事件序列
    // 每次只执行一种，由调用方校验结果，未生效再换下一种——避免重复触发同一处理器。
    function clickEl(el, strategy) {
        if (!el) return false;
        const way = typeof strategy === 'number' ? strategy : 0;

        try {
            if (way === 0 && typeof el.click === 'function') {
                el.click();
                return true;
            }
            if (way === 1) {
                el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
                return true;
            }
            if (way === 2) {
                const jq = (window.unsafeWindow || window).jQuery || window.jQuery;
                if (jq && jq.fn) {
                    jq(el).trigger('click');
                    return true;
                }
                return false;
            }
            if (way === 3) {
                ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach((type) => {
                    el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
                });
                return true;
            }
            return false;
        } catch (e) {
            return false;
        }
    }

    function setFieldValue(el, value) {
        if (!el) return false;
        el.value = value;
        fire(el, 'input');
        fire(el, 'change');
        fire(el, 'keyup');
        return true;
    }

    // 站点用 jQuery .show()/.fadeIn() 切换显隐，都会落到内联 style 上；
    // 优先读内联样式（不依赖布局计算），读不到再退回 computedStyle。
    function isVisible(el) {
        if (!el) return false;
        const inline = el.style;
        if (inline && inline.display) return inline.display !== 'none' && inline.visibility !== 'hidden';
        if (el.hidden) return false;
        try {
            const style = window.getComputedStyle(el);
            if (!style) return true;
            return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
        } catch (e) {
            return true;
        }
    }

    async function waitFor(fn, timeout, interval) {
        const t0 = Date.now();
        const limit = typeof timeout === 'number' ? timeout : 8000;
        const step = typeof interval === 'number' ? interval : CFG.POLL;
        while (Date.now() - t0 < limit) {
            let v = null;
            try { v = fn(); } catch (e) { v = null; }
            if (v) return v;
            await sleep(step);
        }
        return null;
    }

    /* ============================ 页面级拦截器 ============================ */
    // 区块在 document-start 注入，早于站点全部 JS，保证 alert/confirm 覆写生效。

    function installPageHooks() {
        const hook = document.createElement('script');
        hook.textContent = `
            (function () {
                try {
                    var AUTO_KEY = '${CFG.AUTO_KEY}';
                    var ALERT_KEY = '${CFG.ALERT_KEY}';
                    var SEQ_KEY = '${CFG.ALERT_SEQ_KEY}';

                    function isAuto() {
                        try { return sessionStorage.getItem(AUTO_KEY) === 'true'; } catch (e) { return false; }
                    }

                    function record(message) {
                        var msg = String(message == null ? '' : message);
                        try {
                            sessionStorage.setItem(ALERT_KEY, msg);
                            var seq = parseInt(sessionStorage.getItem(SEQ_KEY) || '0', 10) + 1;
                            sessionStorage.setItem(SEQ_KEY, String(seq));
                        } catch (e) { /* ignore */ }
                        try {
                            document.dispatchEvent(new CustomEvent('szu:alert', { detail: msg }));
                        } catch (e) { /* ignore */ }
                        return msg;
                    }

                    var nativeAlert = window.alert;
                    window.alert = function (message) {
                        record(message);
                        if (isAuto()) { return; }
                        try { return nativeAlert.apply(window, arguments); } catch (e) { /* ignore */ }
                    };

                    var nativeConfirm = window.confirm;
                    window.confirm = function (message) {
                        var text = record(message);
                        if (text.indexOf('所有评价都为A') >= 0 || text.indexOf('返回评价页面修改') >= 0) { return false; }
                        if (isAuto()) { return true; }
                        if (text.indexOf('确认提交') >= 0 || text.indexOf('是否提交') >= 0) { return true; }
                        try { return nativeConfirm.apply(window, arguments); } catch (e) { return true; }
                    };
                } catch (e) { /* ignore */ }
            })();
        `;
        (document.head || document.documentElement).appendChild(hook);
        hook.remove();
    }

    installPageHooks();

    /* ============================ 站点 alert 读取 ============================ */

    function clearAlertMarker() {
        store.set(CFG.ALERT_SEQ_KEY, store.get(CFG.ALERT_SEQ_KEY) || '0');
        store.set(CFG.ALERT_KEY, '');
    }

    function readAlert() {
        return store.get(CFG.ALERT_KEY) || '';
    }

    /* ============================ 列表页 ============================ */

    function courseNameOf(voiteEl) {
        const card = voiteEl && voiteEl.closest ? voiteEl.closest('.course-card') : null;
        const h1 = card ? $('.course-info h1 span', card) : null;
        return textOf(h1) || '未知课程';
    }

    function readListStats() {
        const voites = $$('.voite');
        const failed = store.json(CFG.FAIL_KEY, {});
        let done = 0, todo = 0, blocked = 0, skipped = 0;

        voites.forEach((el) => {
            const state = (el.getAttribute('evalstate') || '').toLowerCase();
            const label = textOf(el);
            const participate = el.getAttribute('participate');
            if (state === 'eval' || label === '已评教') {
                done += 1;
            } else if (state === 'noeval' || label === '点击评教') {
                if (participate === '0') {
                    blocked += 1;
                } else if ((failed[el.getAttribute('scid')] || 0) < CFG.MAX_FAIL_PER_COURSE) {
                    todo += 1;
                } else {
                    skipped += 1;
                }
            } else {
                skipped += 1; // 未开通 / 已过期
            }
        });

        const total = done + todo + blocked;
        return {
            ready: voites.length > 0,
            done, todo, blocked, skipped, total,
            siteDone: parseInt(textOf($('.eval-course-value')), 10),
            siteTodo: parseInt(textOf($('.not-eval-course-value')), 10),
        };
    }

    function pickCourse() {
        const failed = store.json(CFG.FAIL_KEY, {});
        const list = $$('.voite').filter((el) => {
            const state = (el.getAttribute('evalstate') || '').toLowerCase();
            const label = textOf(el);
            const usable = state === 'noeval' || label === '点击评教';
            if (!usable) return false;
            if (el.getAttribute('participate') === '0') return false;
            if ((failed[el.getAttribute('scid')] || 0) >= CFG.MAX_FAIL_PER_COURSE) return false;
            return true;
        });
        return list[0] || null;
    }

    function pickParticipatable() {
        const failed = store.json(CFG.FAIL_KEY, {});
        return $$('.set-participate').filter((btn) => {
            if (btn.getAttribute('disabled') === '1') return false;
            if (btn.getAttribute('participate') !== '0') return false;
            return !failed['p:' + btn.getAttribute('scid')];
        })[0] || null;
    }

    // 站点把 score-type 映射成 Result 页的 parameter（见 index.js 的 voite 点击逻辑）
    function scoreTypeToParameter(scoreType) {
        const t = String(scoreType || '');
        if (t === '2') return 'slider';
        if (t === '4') return 'mobile-slider';
        return 'option';
    }

    // 统一导航入口：Tampermonkey 沙箱下有时 location.href 赋值不生效，逐级兜底
    function navigate(url) {
        if (!url) return false;
        // 测试注入点：仅用于本地 jsdom 验证跳转目标，线上不存在
        if (typeof window.__SZU_NAV_HOOK__ === 'function') {
            try { window.__SZU_NAV_HOOK__(url); return true; } catch (e) { /* ignore */ }
        }
        try { window.location.assign(url); return true; } catch (e) { /* ignore */ }
        try { window.location.href = url; return true; } catch (e) { /* ignore */ }
        try { (window.unsafeWindow || window).location.href = url; return true; } catch (e) { /* ignore */ }
        try { window.open(url, '_self'); return true; } catch (e) { /* ignore */ }
        return false;
    }

    // 用 .voite 上的属性拼出站点自己的详情页 URL（等价于 index.js 里那次跳转）
    function voiteDirectUrl(el) {
        if (!el) return null;
        const scid = el.getAttribute('scid');
        if (!scid) return null;
        const parameter = scoreTypeToParameter(el.getAttribute('score-type'));
        const courseFrom = el.getAttribute('coursefrom');
        let url = '../Result2/Result.html?id=' + encodeURIComponent(scid) + '&parameter=' + parameter;
        if (courseFrom && courseFrom !== 'undefined' && courseFrom !== 'null') {
            url += '&courseFrom=' + encodeURIComponent(courseFrom);
        }
        return new URL(url, location.href).href;
    }

    function saveScrollPos() {
        try {
            const main = document.getElementById('main');
            if (main) sessionStorage.setItem('student2-page-scroll-pos', String(main.scrollTop));
        } catch (e) { /* ignore */ }
    }

    function bumpFail(key) {
        const failed = store.json(CFG.FAIL_KEY, {});
        failed[key] = (failed[key] || 0) + 1;
        store.set(CFG.FAIL_KEY, JSON.stringify(failed));
    }

    function buildListPanel() {
        const running = isAutoMode();
        const panel = document.createElement('div');
        panel.id = 'szu-top-panel';
        panel.innerHTML = `
            <div class="panel-header">
                <div class="title-area">
                    <span class="main-title">SZU 一键评教助手 <em>v11</em></span>
                    <a href="${CFG.GITHUB_URL}" target="_blank" class="github-link" rel="noopener">
                        <svg height="18" viewBox="0 0 16 16" width="18" fill="currentColor"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"></path></svg>
                        <span>GitHub</span>
                    </a>
                </div>
            </div>
            <div class="panel-body">
                <div class="stat-container">
                    <div class="stat-box">
                        <div class="stat-label">已评课程</div>
                        <div class="stat-value finish" id="p-done">-</div>
                    </div>
                    <div class="stat-divider">/</div>
                    <div class="stat-box">
                        <div class="stat-label">待评课程</div>
                        <div class="stat-value remain" id="p-todo">-</div>
                    </div>
                    <div class="stat-box">
                        <div class="stat-label">不参评</div>
                        <div class="stat-value skip" id="p-blocked">-</div>
                    </div>
                </div>
                <div class="progress-container">
                    <div class="progress-bar-bg"><div class="progress-bar-fill" style="width: 0%"></div></div>
                    <div class="progress-text" id="p-percent">读取数据中…</div>
                </div>
                <div class="panel-status" id="p-status">等待课程列表…</div>
                <button id="szu-action-btn" class="${running ? 'running' : 'idle'}">
                    ${running ? '⚡ 全自动运行中（点击停止）' : '🚀 启动全自动评教'}
                </button>
                <button id="szu-participate-btn" class="ghost" style="display: none;">
                    🧩 一键开启剩余课程参评
                </button>
            </div>
        `;
        document.body.appendChild(panel);
        return panel;
    }

    function setListStatus(msg) {
        const el = $('#p-status');
        if (el) el.textContent = msg;
    }

    async function runListPage() {
        const panel = buildListPanel();
        const listStartAt = Date.now();
        let autoRunning = false;
        let stopped = false;

        const btn = $('#szu-action-btn', panel);
        const participateBtn = $('#szu-participate-btn', panel);

        function refresh() {
            const s = readListStats();
            const doneEl = $('#p-done', panel);
            const todoEl = $('#p-todo', panel);
            const blockedEl = $('#p-blocked', panel);
            const percentEl = $('#p-percent', panel);
            const fillEl = $('.progress-bar-fill', panel);

            if (!s.ready) {
                doneEl.textContent = '-';
                todoEl.textContent = '-';
                blockedEl.textContent = '-';
                const waited = Date.now() - listStartAt;
                if (/^(等待课程列表…|正在读取课程列表…|未检测到课程卡片)/.test(textOf($('#p-status', panel)))) {
                    setListStatus(waited > 8000
                        ? '未检测到课程卡片：请确认已登录，或刷新页面重试'
                        : '正在读取课程列表…');
                }
                return s;
            }

            doneEl.textContent = s.done;
            todoEl.textContent = s.todo;
            blockedEl.textContent = s.blocked;

            let percent = s.total > 0 ? Math.round((s.done / s.total) * 100) : 100;
            fillEl.style.width = percent + '%';
            percentEl.textContent = '当前进度: ' + percent + '%（共 ' + s.total + ' 门）' + (s.skipped ? '，已跳过 ' + s.skipped + ' 门' : '');

            if (s.todo === 0 && s.blocked === 0 && s.total > 0) {
                fillEl.style.background = '#4CAF50';
                btn.className = 'finished';
                btn.textContent = '🎉 所有课程评教已完成';
                btn.disabled = true;
            }

            if (s.blocked > 0) {
                participateBtn.style.display = 'block';
                participateBtn.textContent = '🧩 一键开启剩余 ' + s.blocked + ' 门课程参评';
            } else {
                participateBtn.style.display = 'none';
            }

            // 数据就绪后把占位文案换成实际状态，避免一直显示「等待课程列表…」
            if (!isAutoMode() && /^(等待课程列表…|正在读取课程列表…|未检测到课程卡片)/.test(textOf($('#p-status', panel)))) {
                setListStatus('数据已就绪：待评 ' + s.todo + ' 门'
                    + (s.blocked ? '，不参评 ' + s.blocked + ' 门' : '')
                    + (s.done ? '，已评 ' + s.done + ' 门' : '')
                    + '，可启动全自动评教');
            }
            return s;
        }

        async function enableParticipate() {
            const target = pickParticipatable();
            if (!target) {
                setListStatus('剩余课程无法开启参评（缺少「是否开课」按钮或已置灰）');
                return false;
            }
            const scid = target.getAttribute('scid');
            bumpFail('p:' + scid);
            setListStatus('正在开启参评…');
            clickEl(target);
            const dialog = await waitFor(() => {
                const d = $('#participateDialog');
                return d && isVisible(d) ? d : null;
            }, 4000, 150);
            if (!dialog) {
                setListStatus('开课弹窗未出现，跳过该课程');
                return false;
            }
            clickEl($('#participateYes'));
            await sleep(150);

            // 确认按钮只点一次：站点会发 POST 并 reload，重复点击会重复提交
            let confirmed = false;
            for (let attempt = 0; attempt < 3 && !confirmed; attempt++) {
                clickEl($('#participateConfirm'), attempt);
                await sleep(400);
                confirmed = !!document.querySelector('.participate-confirm, #participateConfirm');
            }
            setListStatus('已提交参评状态，等待列表刷新…');
            await sleep(6000);
            return true;
        }

        async function autoLoop() {
            if (autoRunning) return;
            autoRunning = true;

            while (isAutoMode() && !stopped) {
                const s = readListStats();

                if (!s.ready) {
                    setListStatus('等待课程列表数据加载…');
                    await sleep(700);
                    continue;
                }

                if (s.todo === 0) {
                    if (s.blocked > 0 && pickParticipatable()) {
                        const ok = await enableParticipate();
                        if (ok) continue;
                    }
                    await finishAll(s);
                    return;
                }

                const target = pickCourse();
                if (!target) {
                    setListStatus('未找到可评教课程，等待数据刷新…');
                    await sleep(1000);
                    continue;
                }

                const scid = target.getAttribute('scid');
                const name = courseNameOf(target);
                const direct = voiteDirectUrl(target);
                const hrefBefore = location.href;

                setListStatus('正在进入课程：' + name);

                // 直接按站点自己的 URL 规则进入详情页。
                // 不先点 .voite：站点点击处理器会 alert 阻塞，且依赖 jQuery 委托绑定，
                // 列表重建后节点可能已脱离文档，点不动；直达不受这些影响。
                saveScrollPos();
                if (direct) {
                    setListStatus('进入课程：' + name);
                    navigate(direct);
                    await sleep(2600);
                }

                // 已经发起跳转就直接退出循环，等页面卸载；继续点击可能触发二次跳转
                if (location.href !== hrefBefore) return;

                // 直达没生效时再退回「模拟点击」路径
                setListStatus('直达未跳转，尝试点击「' + name + '」…');
                clearAlertMarker();
                const fresh = $$('.voite').filter((el) => el.getAttribute('scid') === scid)[0] || target;
                clickEl(fresh);
                await sleep(2000);

                if (location.href !== hrefBefore) return;

                const siteAlert = readAlert();
                bumpFail(scid);
                store.set('SZU_LAST_FAIL', name + '｜' + (direct || '无直达链接') + '｜' + (siteAlert || '无站点提示'));
                setListStatus('课程「' + name + '」未能进入评教页'
                    + (siteAlert ? '（站点提示：' + siteAlert + '）' : '')
                    + '，已跳过');
                await sleep(1200);
            }
        }

        async function finishAll(s) {
            if (!isAutoMode()) return;
            store.del(CFG.AUTO_KEY);
            store.del(CFG.FAIL_KEY);
            setListStatus('全部完成：已评 ' + s.done + ' 门' + (s.blocked ? '，跳过 ' + s.blocked + ' 门不参评课程' : '') + (s.skipped ? '，跳过 ' + s.skipped + ' 门未开通/已过期课程' : ''));
            btn.className = 'finished';
            btn.textContent = '🎉 所有课程评教已完成';
            btn.disabled = true;
            await sleep(1200);
            location.reload();
        }

        btn.addEventListener('click', () => {
            if (isAutoMode()) {
                store.del(CFG.AUTO_KEY);
                store.del(CFG.FAIL_KEY);
                stopped = true;
                location.reload();
                return;
            }
            const s = readListStats();
            if (!s.ready) {
                setListStatus('课程数据还没加载出来，请稍等…');
                return;
            }
            if (s.todo === 0 && s.blocked === 0) {
                setListStatus('没有需要评教的课程了');
                return;
            }
            store.del(CFG.FAIL_KEY);
            store.set(CFG.AUTO_KEY, 'true');
            location.reload();
        });

        participateBtn.addEventListener('click', async () => {
            const s = readListStats();
            if (s.blocked === 0) {
                setListStatus('没有需要开启参评的课程');
                return;
            }
            const ok = await enableParticipate();
            if (ok) refresh();
        });

        setInterval(refresh, 600);

        if (isAutoMode()) {
            setListStatus('全自动模式启动，扫描课程列表…');
            autoLoop();
        } else {
            refresh();
        }
    }

    /* ============================ 评教页 ============================ */

    function buildEvalBar() {
        const auto = isAutoMode();
        const bar = document.createElement('div');
        bar.id = 'szu-eval-bar';
        bar.className = auto ? 'auto' : 'manual';
        bar.innerHTML = '<span class="dot"></span><span id="szu-eval-text">' + (auto ? '全自动模式：准备中…' : '手动模式：请自行选择并提交') + '</span>';
        document.body.appendChild(bar);
        return bar;
    }

    function setEvalStatus(msg) {
        const el = document.getElementById('szu-eval-text');
        if (el) el.textContent = msg;
    }

    function selectOption(li) {
        if (!li) return false;
        const box = li.closest('.question-box');
        const lis = box ? $$('li.options', box) : [];

        for (let attempt = 0; attempt < 3; attempt++) {
            clickEl(li, attempt);
            if (li.classList.contains('selected')) {
                if (box) {
                    const state = $('.Option-state', box);
                    if (state) state.style.display = 'none';
                    box.style.borderColor = '#3268F0';
                }
                return true;
            }
        }

        // 点击始终没生效（沙箱事件被吞）时，直接复刻站点 handler 的结果状态：
        // saveEval 只读 li.selected 与 choice 属性，所以这样提交依然正确。
        if (!lis.length) return false;
        lis.forEach((other) => other.classList.remove('selected'));
        li.classList.add('selected');
        if (box) {
            const state = $('.Option-state', box);
            if (state) state.style.display = 'none';
            const hint = box.nextElementSibling;
            if (hint && hint.classList && hint.classList.contains('hint')) hint.style.display = 'none';
        }
        if (typeof (window.unsafeWindow || window).changeScore === 'function') {
            try { (window.unsafeWindow || window).changeScore(li); } catch (e) { /* ignore */ }
        }
        return li.classList.contains('selected');
    }

    function fillOptionBoxes() {
        $$('.question-box').forEach((box) => {
            const lis = $$('li.options', box);
            if (!lis.length) return;
            const questionText = textOf($('.question-box-header', box));
            const typeText = textOf($('.itemType', box));
            const isMultiple = typeText.indexOf('多选') >= 0;

            if (isMultiple) {
                if (!lis.some((li) => li.classList.contains('selected'))) {
                    selectOption(lis[0]);
                }
                return;
            }

            let preferred = lis.filter((li) => li.getAttribute('choice') === 'choice1')[0] || lis[0];
            if (questionText.includes("总体而言，你在本门课程中的收获程度如何")) {
                preferred = lis.filter((li) => li.innerText.includes('收获非常大'))[0] || preferred;
            }
            if (!preferred.classList.contains('selected')) {
                selectOption(preferred);
            }
        });
    }

    function fillSliders() {
        // 滑条版式（parameter=mobile-slider / slider）：分值挂在 .question-box 的 valueNormal 属性上，
        // 必须触发 input 事件让站点自己的 handler 回填 choice/label，否则提交判定为「未填写」。
        $$('.question-box').forEach((box) => {
            const range = $('input.slider-range', box);
            if (!range) return;
            // 单一档位题目站点已预置 choice/valueNormal（滑块不可拖动），视为已作答
            if (box.getAttribute('valueNormal') !== null && box.getAttribute('choice')) return;
            setRangeValue(range, parseInt(range.max, 10) || 100);
        });
    }

    function setRangeValue(range, value) {
        if (!range) return false;
        const box = range.closest ? range.closest('.question-box') : null;

        range.value = String(value);
        fire(range, 'input');
        fire(range, 'change');

        // 站点 handler 未生效时（沙箱事件被吞），手动复刻它的结果状态
        if (box && box.getAttribute('valueNormal') === null) {
            const w = window.unsafeWindow || window;
            let opts = range.__questionOption || null;
            if (!opts && w.jQuery && box) {
                try {
                    const sourceData = w.jQuery(box).data('sourceData');
                    if (sourceData && sourceData.questionOption) opts = sourceData.questionOption;
                } catch (e) { /* ignore */ }
            }
            let matched = null;
            if (opts) {
                Object.keys(opts).forEach((key) => {
                    const opt = opts[key];
                    const low = Number(opt.valueLow);
                    const high = Number(opt.valueHigh);
                    if (value >= low && value <= high) matched = { key, label: opt.label };
                });
            }
            if (matched) {
                box.setAttribute('choice', matched.key);
                box.setAttribute('label', matched.label);
                const labelEl = $('.slider-label', box);
                if (labelEl) {
                    labelEl.classList.remove('placeholder');
                    labelEl.textContent = matched.label;
                }
            }
            box.setAttribute('valueNormal', String(value));
            const valEl = $('.slider-value', box);
            if (valEl) {
                valEl.classList.remove('placeholder');
                valEl.textContent = String(value);
            }
            const state = $('.Option-state', box);
            if (state) state.style.display = 'none';
        }
        return true;
    }

    function fillTextAndSelect() {
        $$('textarea.text-input').forEach((el) => {
            if (!el.value.trim()) setFieldValue(el, CFG.TEXT_ANSWER);
        });

        $$('.sub_type-select select, select.score-select').forEach((sel) => {
            const current = sel.value;
            if (current && current !== '--') return;
            const opt = Array.prototype.slice.call(sel.options).filter((o) => o.value !== '' && o.value !== '--')[0];
            if (opt) {
                sel.value = opt.value;
                fire(sel, 'change');
            }
        });
    }

    function fillBelongBoxes() {
        $$('textarea.belong-text').forEach((el) => {
            const box = el.closest('.question-box_belong') || el.closest('.student-question-box') || el.parentElement;
            if (!isVisible(box)) return;
            if (!el.value.trim()) setFieldValue(el, CFG.ADVICE_TEXT);
        });
    }

    function fillAdvice() {
        const advice = $('textarea.advice-input');
        if (!advice) return false;
        if (!advice.value.trim()) setFieldValue(advice, CFG.ADVICE_TEXT);
        return true;
    }

    function fillAll() {
        fillOptionBoxes();
        fillSliders();
        fillTextAndSelect();
        fillBelongBoxes();
        fillAdvice();
        return verifyFilled();
    }

    // 校验填充结果，返回本轮仍未完成的题目数（供调用方决定是否重试）
    function verifyFilled() {
        let missing = 0;
        $$('.question-box').forEach((box) => {
            const lis = $$('li.options', box);
            const range = $('input.slider-range', box);
            if (lis.length && !lis.some((li) => li.classList.contains('selected'))) missing += 1;
            if (range && box.getAttribute('valueNormal') === null) missing += 1;
        });
        $$('textarea.text-input').forEach((el) => { if (!el.value.trim()) missing += 1; });
        $$('.sub_type-select select').forEach((sel) => { if (!sel.value || sel.value === '--') missing += 1; });
        return missing;
    }

    function fillMissingByHints() {
        let filled = false;
        $$('.hint').forEach((hint) => {
            const box = hint.previousElementSibling;
            if (!box) return;
            const lis = $$('li.options', box);
            if (lis.length) {
                const preferred = lis.filter((li) => li.getAttribute('choice') === 'choice1')[0] || lis[0];
                if (!preferred.classList.contains('selected')) {
                    selectOption(preferred);
                    filled = true;
                }
            }
            const ta = $('textarea.text-input, textarea.belong-text', box);
            if (ta && !ta.value.trim()) {
                setFieldValue(ta, CFG.TEXT_ANSWER);
                filled = true;
            }
            const range = $('input.slider-range', box);
            if (range && box.getAttribute('valueNormal') === null) {
                setRangeValue(range, parseInt(range.max, 10) || 100);
                filled = true;
            }
            const sel = $('select', box);
            if (sel && (!sel.value || sel.value === '--')) {
                const opt = Array.prototype.slice.call(sel.options).filter((o) => o.value !== '' && o.value !== '--')[0];
                if (opt) {
                    sel.value = opt.value;
                    fire(sel, 'change');
                    filled = true;
                }
            }
        });
        return filled;
    }

    // 站点在 optionOnly === '0' 时禁止所有单选/滑条取同一档位，这里做最小差异化。
    function diversifyChoices() {
        return diversifyOptionBoxes() || diversifySliders();
    }

    function diversifyOptionBoxes() {
        const boxes = $$('.question-box').filter((box) => {
            const lis = $$('li.options', box);
            if (lis.length < 2) return false;
            return textOf($('.itemType', box)).indexOf('多选') < 0;
        });
        if (!boxes.length) return false;
        const target = boxes[boxes.length - 1];
        const lis = $$('li.options', target);
        clickEl(lis[1]);
        return true;
    }

    // 滑条没有固定档位表，只能试值：找到第一个能使 choice 与其它题目不同的分数。
    function diversifySliders() {
        const boxes = $$('.question-box').filter((box) => $('input.slider-range', box));
        if (boxes.length < 2) return false;

        const target = boxes[boxes.length - 1];
        const range = $('input.slider-range', target);
        const min = parseInt(range.min, 10) || 0;
        const max = parseInt(range.max, 10) || 100;
        if (max <= min) return false;

        const others = boxes
            .filter((b) => b !== target)
            .map((b) => b.getAttribute('choice'))
            .filter(Boolean);

        const candidates = [];
        const mid = Math.floor((min + max) / 2);
        if (mid !== max) candidates.push(mid);
        const stride = Math.max(1, Math.floor((max - min) / 10));
        for (let v = max - stride; v > min; v -= stride) candidates.push(v);
        candidates.push(min);

        for (let i = 0; i < candidates.length; i++) {
            setRangeValue(range, candidates[i]);
            const choice = target.getAttribute('choice');
            if (choice && others.indexOf(choice) < 0) return true;
        }
        return true;
    }

    function popupShown() {
        const popup = $('.popup');
        return popup && isVisible(popup);
    }

    function navigateToList() {
        if (/\/Student2\/index\.html/i.test(location.href)) return;
        const target = new URL('../Student2/index.html', location.href).href;
        location.href = target;
    }

    async function dismissSuggestDialog() {
        let sawDialog = false;
        for (let i = 0; i < 20; i++) {
            const dialog = document.getElementById('eas-dialog');
            if (!dialog) {
                // 弹窗可能稍后才出现，前几轮再观察一下
                if (!sawDialog && i < 10) { await sleep(200); continue; }
                return true;
            }
            sawDialog = true;
            const btn = document.getElementById('eas-close-btn');
            setEvalStatus('关闭测评建议弹窗…');
            if (btn) {
                clickEl(btn);
                await sleep(150);
                if (!document.getElementById('eas-dialog')) return true;
                // 仍存在：用 jQuery 触发一次
                try {
                    const jq = (window.unsafeWindow || window).jQuery || window.jQuery;
                    if (jq) { jq(btn).trigger('click'); await sleep(150); }
                } catch (e) { /* ignore */ }
                if (!document.getElementById('eas-dialog')) return true;
                // 再兜底：直接移除站点自己追加的遮罩与弹窗节点
                try {
                    const mask = document.getElementById('eas-mask');
                    if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
                    if (btn.parentNode && btn.parentNode.click) btn.click();
                } catch (e) { /* ignore */ }
                await sleep(200);
                if (!document.getElementById('eas-dialog')) return true;
            } else {
                await sleep(250);
            }
        }
        return !document.getElementById('eas-dialog');
    }

    async function submitWithConfirm() {
        for (let attempt = 0; attempt < 3; attempt++) {
            clearAlertMarker();
            const submitBtn = $('#submitBtn');
            if (!submitBtn) return 'no-submit-button';

            setEvalStatus(attempt === 0 ? '提交评价…' : '第 ' + (attempt + 1) + ' 次尝试提交…');
            clickEl(submitBtn);

            const outcome = await waitFor(() => {
                if (popupShown()) return { type: 'popup' };

                const confirmBtn = $('.cfm-dialog .cfm-btn-confirm');
                if (confirmBtn) {
                    setEvalStatus('确认「正式提交」…');
                    clickEl(confirmBtn);
                    return null;
                }

                if ($$('.hint').length) return { type: 'hint' };

                const alertText = readAlert();
                if (alertText) return { type: 'alert', text: alertText };

                const sendState = textOf($('.Sendstate p'));
                if (sendState.indexOf('提交失败') >= 0) return { type: 'failure' };

                return null;
            }, 8000, 200);

            if (!outcome) continue;

            if (outcome.type === 'popup') return 'submitted';

            if (outcome.type === 'hint') {
                setEvalStatus('存在未填题目，补填后重试…');
                fillMissingByHints();
                await sleep(400);
                continue;
            }

            if (outcome.type === 'failure') {
                setEvalStatus('站点返回提交失败，重试…');
                await sleep(800);
                continue;
            }

            if (outcome.type === 'alert') {
                const msg = outcome.text;
                if (msg.indexOf('同一个选项') >= 0 || msg.indexOf('相同的分数档位') >= 0) {
                    setEvalStatus('站点要求选项差异化，调整后重试…');
                    diversifyChoices();
                    await sleep(400);
                    continue;
                }
                if (msg.indexOf('意见') >= 0) {
                    setEvalStatus('补填意见内容…');
                    fillAdvice();
                    await sleep(300);
                    continue;
                }
                if (msg.indexOf('停留满') >= 0 || msg.indexOf('测评建议') >= 0) {
                    setEvalStatus('尚未满足停留时长，继续等待…');
                    await waitFor(() => {
                        const b = $('#submitBtn');
                        return b && !b.disabled ? true : null;
                    }, CFG.SUBMIT_GATE_TIMEOUT, 500);
                    continue;
                }
                if (msg.indexOf('重复提交') >= 0) {
                    return 'duplicated';
                }
                setEvalStatus('站点提示：' + msg);
                await sleep(600);
                continue;
            }
        }
        return 'failed';
    }

    async function handleSubmitted() {
        const closeBtn = $('.close-btn');
        const jumpBack = closeBtn ? closeBtn.getAttribute('jump-back') : null;
        setEvalStatus('提交成功（' + (jumpBack === 'true' ? '返回列表' : '已评过/匿名模式，手动返回列表') + '）');

        // jump-back 为 true 时站点会自行跳回列表页；否则 closePage() 会关闭标签页，改为脚本自己跳
        if (closeBtn && jumpBack === 'true') clickEl(closeBtn);
        await sleep(1600);
        navigateToList();
        await sleep(3000);
        // 站点未跳转时的兜底
        if (!/\/Student2\/index\.html/i.test(location.href)) {
            location.href = new URL('../Student2/index.html', location.href).href;
        }
    }

    function evalCourseId() {
        const matched = /[?&]id=([^&]+)/.exec(location.search);
        return matched ? decodeURIComponent(matched[1]) : null;
    }

    // 评教页没走通时，把该课程记到失败表，列表页才不会反复重试同一门
    function markEvalFailure(reason) {
        const id = evalCourseId();
        if (id) bumpFail(id);
        setEvalStatus(reason);
    }

    // 任何未捕获异常都要显示到状态条上，避免"卡住但不知道为什么"
    function reportError(phase, err) {
        const msg = (err && (err.message || err)) || String(err);
        setEvalStatus('出错（' + phase + '）：' + msg);
        try { console.error('[SZU评教]', phase, err); } catch (e) { /* ignore */ }
    }

    async function runEvaluationPage() {
        buildEvalBar();

        if (!isAutoMode()) {
            setEvalStatus('手动模式：脚本不会自动提交');
            return;
        }

        try {
            await evaluationFlow();
        } catch (err) {
            reportError('评教页', err);
            await sleep(1500);
            markEvalFailure('评教页异常：' + ((err && err.message) || err));
            navigateToList();
        }
    }

    async function evaluationFlow() {
        setEvalStatus('等待页面数据加载…');

        // 1) 阅读须知与题目渲染的竞态：有须知先确认，无须知直接等题目
        const firstStep = await waitFor(() => {
            const readBox = $('.read-info-container');
            if (readBox && isVisible(readBox)) return { type: 'readinfo' };
            if ($$('.question-box').length > 0) return { type: 'questions' };
            return null;
        }, 8000, 200);

        if (firstStep && firstStep.type === 'readinfo') {
            setEvalStatus('阅读须知：自动确认');
            clickEl($('.read-info-button.ok'));
            await sleep(600);
        }

        // 2) 等待题目渲染（站点异步拉取题库，渲染后还有 100ms 淡入）
        const rendered = await waitFor(() => {
            if ($$('.question-box').length > 0) return true;
            return null;
        }, CFG.QUESTION_TIMEOUT, 300);

        if (!rendered) {
            markEvalFailure('该课程未渲染出题目（可能是不支持的版式），已记录并返回列表');
            await sleep(1200);
            navigateToList();
            return;
        }

        // 3) 测评建议弹窗（先关它，否则遮罩会影响后续点击）
        await dismissSuggestDialog();

        // 4) 填充 + 校验重试
        setEvalStatus('自动填充题目…');
        let missing = 0;
        for (let i = 0; i < 5; i++) {
            missing = fillAll();
            if (missing === 0 && !$$('.hint').length) break;
            fillMissingByHints();
            await sleep(350);
            missing = verifyFilled();
            if (missing === 0) break;
        }

        if (missing > 0) {
            markEvalFailure('仍有 ' + missing + ' 道题未能自动填写（页面结构可能已更新），已记录并返回列表');
            await sleep(1200);
            navigateToList();
            return;
        }

        // 5) 等提交门禁（站点新增：页面最低停留时长 + 按钮倒计时）
        setEvalStatus('等待提交门禁放行…');
        const gate = await waitFor(() => {
            const b = $('#submitBtn');
            if (!b) return null;
            if (b.disabled) return null;
            if (/\(\s*\d+\s*秒\s*\)/.test(textOf(b))) return null;
            const post = $('.post');
            if (post && !isVisible(post)) return null;
            return b;
        }, CFG.SUBMIT_GATE_TIMEOUT, 500);

        if (!gate) {
            markEvalFailure('等待提交按钮超时，已记录并返回列表');
            await sleep(1000);
            navigateToList();
            return;
        }

        // 6) 提交
        const result = await submitWithConfirm();

        if (result === 'submitted') {
            await handleSubmitted();
            return;
        }

        markEvalFailure('自动提交未完成（' + result + '），已记录并返回列表');
        await sleep(1500);
        navigateToList();
    }

    /* ============================ 样式 ============================ */

    GM_addStyle(`
        #szu-top-panel {
            position: fixed; top: 14px; left: 50%; transform: translateX(-50%);
            width: 430px; max-width: 94vw; background: #fff; border-radius: 16px;
            box-shadow: 0 10px 40px rgba(0,0,0,.18), 0 0 0 1px rgba(0,0,0,.05);
            z-index: 999999; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
            overflow: hidden; animation: szuSlideDown .5s cubic-bezier(.2,.8,.2,1);
        }
        #szu-top-panel .panel-header {
            padding: 12px 18px; background: #f8f9fa; border-bottom: 1px solid #eee;
        }
        #szu-top-panel .title-area { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
        #szu-top-panel .main-title { font-size: 16px; font-weight: 700; color: #333; letter-spacing: -.4px; }
        #szu-top-panel .main-title em { font-style: normal; font-size: 11px; color: #3268F0; background: #E6EEFF; border-radius: 6px; padding: 1px 5px; margin-left: 4px; }
        #szu-top-panel .github-link {
            display: inline-flex; align-items: center; gap: 5px; text-decoration: none;
            color: #666; font-size: 12px; font-weight: 500; padding: 3px 9px; border-radius: 20px;
            background: #fff; border: 1px solid #ddd; transition: all .2s;
        }
        #szu-top-panel .github-link:hover { background: #333; color: #fff; border-color: #333; }
        #szu-top-panel .panel-body { padding: 16px 18px 18px; }
        #szu-top-panel .stat-container { display: flex; justify-content: center; align-items: center; gap: 18px; margin-bottom: 12px; }
        #szu-top-panel .stat-box { text-align: center; min-width: 62px; }
        #szu-top-panel .stat-label { font-size: 11px; color: #888; margin-bottom: 3px; }
        #szu-top-panel .stat-value { font-size: 22px; font-weight: 800; line-height: 1; }
        #szu-top-panel .stat-value.finish { color: #4CAF50; }
        #szu-top-panel .stat-value.remain { color: #F44336; }
        #szu-top-panel .stat-value.skip { color: #FF9800; }
        #szu-top-panel .stat-divider { font-size: 18px; color: #ddd; font-weight: 300; }
        #szu-top-panel .progress-container { margin-bottom: 10px; }
        #szu-top-panel .progress-bar-bg { height: 9px; background: #f0f0f0; border-radius: 5px; overflow: hidden; }
        #szu-top-panel .progress-bar-fill {
            height: 100%; width: 0%; border-radius: 5px; transition: width .4s ease;
            background: linear-gradient(90deg, #4facfe 0%, #00f2fe 100%);
        }
        #szu-top-panel .progress-text { text-align: right; font-size: 11px; color: #999; margin-top: 4px; }
        #szu-top-panel .panel-status {
            font-size: 12px; color: #3268F0; background: #F3F7FF; border-radius: 8px;
            padding: 7px 10px; margin-bottom: 10px; min-height: 18px; line-height: 1.4;
            word-break: break-all;
        }
        #szu-action-btn {
            width: 100%; padding: 12px; border: none; border-radius: 12px; font-size: 15px;
            font-weight: 600; cursor: pointer; transition: transform .1s, box-shadow .2s;
            font-family: inherit;
        }
        #szu-action-btn.idle { background: linear-gradient(135deg, #3268F0 0%, #2196F3 100%); color: #fff; box-shadow: 0 4px 15px rgba(33,150,243,.3); }
        #szu-action-btn.idle:hover { transform: translateY(-2px); box-shadow: 0 6px 20px rgba(33,150,243,.4); }
        #szu-action-btn.running { background: linear-gradient(135deg, #FF9800 0%, #F57C00 100%); color: #fff; box-shadow: 0 4px 15px rgba(255,152,0,.3); animation: szuPulse 1.5s infinite; }
        #szu-action-btn.finished { background: #E8F5E9; color: #4CAF50; cursor: default; box-shadow: none; }
        #szu-participate-btn {
            width: 100%; margin-top: 8px; padding: 9px; border-radius: 10px; font-size: 13px;
            font-weight: 600; cursor: pointer; background: #FFF8E1; color: #B26A00;
            border: 1px dashed #FFC107; font-family: inherit;
        }
        #szu-participate-btn:hover { background: #FFF3CD; }

        #szu-eval-bar {
            position: fixed; top: 0; left: 0; width: 100%; height: 34px; color: #fff;
            z-index: 999999; display: flex; align-items: center; justify-content: center; gap: 8px;
            font-size: 13px; font-weight: 600; box-shadow: 0 2px 10px rgba(0,0,0,.18);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
        }
        #szu-eval-bar.auto { background: linear-gradient(90deg, #FF9800, #F57C00); }
        #szu-eval-bar.manual { background: linear-gradient(90deg, #2196F3, #3268F0); }
        #szu-eval-bar .dot {
            width: 7px; height: 7px; border-radius: 50%; background: #fff;
            animation: szuPulse 1.2s infinite; flex: none;
        }
        #szu-eval-bar #szu-eval-text { max-width: 88vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

        @keyframes szuSlideDown {
            from { opacity: 0; transform: translate(-50%, -18px); }
            to { opacity: 1; transform: translate(-50%, 0); }
        }
        @keyframes szuPulse {
            0% { opacity: 1; } 50% { opacity: .35; } 100% { opacity: 1; }
        }
        @media (max-width: 600px) {
            #szu-top-panel { width: 94vw; top: 10px; }
            #szu-top-panel .stat-value { font-size: 19px; }
        }
    `);

    /* ============================ 路由 ============================ */

    function route() {
        const url = window.location.href;
        if (url.indexOf('Student/Student2/index.html') >= 0) {
            if (!document.body) {
                document.addEventListener('DOMContentLoaded', route);
                return;
            }
            runListPage();
        } else if (url.indexOf('Student/Result2/Result.html') >= 0) {
            if (!document.body) {
                document.addEventListener('DOMContentLoaded', route);
                return;
            }
            runEvaluationPage();
        }
    }

    // 测试钩子：不参与线上逻辑
    try {
        window.__SZU_HELPER__ = {
            CFG,
            store,
            isAutoMode,
            readListStats,
            pickCourse,
            pickParticipatable,
            voiteDirectUrl,
            scoreTypeToParameter,
            evalCourseId,
            fillAll,
            fillMissingByHints,
            diversifyChoices,
            textOf,
            clickEl,
            setFieldValue,
            isVisible,
        };
    } catch (e) { /* ignore */ }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', route);
    } else {
        route();
    }
})();