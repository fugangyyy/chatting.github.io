/* ===========================================================
 * 问卷模块：发布问卷（单选/多选、N 个选项）/ 填写 / 结果收集
 * 系统随机作答：core.js 调用 window.getRandomSurveyCard()，
 *   随机取一题、随机勾选答案（每个选项概率均等），以问卷卡片消息回复。
 * 依赖全局：getStorageKey / localforage / showModal / hideModal / showNotification
 * 数据键：getStorageKey('surveys') / getStorageKey('surveyAnswers')
 * =========================================================== */
(function () {
    'use strict';

    let surveys = [];
    let answers = [];
    let draftQuestions = [];
    let editingSurveyId = null;
    let fillSurveyId = '';
    let resultSurveyId = '';

    // 每份问卷最多被系统自动回复的次数（累计，持久化在问卷数据里）
    const AUTO_REPLY_LIMIT = 3;

    const $ = (id) => document.getElementById(id);

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function uid(prefix) {
        return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    }

    function notify(message, type) {
        if (typeof showNotification === 'function') showNotification(message, type || 'success');
    }

    function formatTime(ts) {
        const d = new Date(ts);
        if (isNaN(d.getTime())) return '—';
        return d.toLocaleString('zh-CN', {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
        });
    }

    async function saveSurveys() {
        try {
            await localforage.setItem(getStorageKey('surveys'), surveys);
            window.surveys = surveys;
        } catch (e) {
            console.warn('[survey] 问卷保存失败', e);
            notify('问卷保存失败，请稍后重试', 'error');
        }
    }

    async function saveAnswers() {
        try {
            await localforage.setItem(getStorageKey('surveyAnswers'), answers);
            window.surveyAnswers = answers;
        } catch (e) {
            console.warn('[survey] 答卷保存失败', e);
            notify('答卷保存失败，请稍后重试', 'error');
        }
    }

    window.initSurveyData = async function () {
        try {
            const savedSurveys = await localforage.getItem(getStorageKey('surveys'));
            surveys = Array.isArray(savedSurveys) ? savedSurveys : [];
        } catch (e) {
            console.warn('[survey] 问卷读取失败', e);
            surveys = [];
        }
        try {
            const savedAnswers = await localforage.getItem(getStorageKey('surveyAnswers'));
            answers = Array.isArray(savedAnswers) ? savedAnswers : [];
        } catch (e) {
            console.warn('[survey] 答卷读取失败', e);
            answers = [];
        }

        surveys = surveys.map(function (s) {
            return {
                id: s.id || uid('sv'),
                title: s.title || '未命名问卷',
                description: s.description || '',
                questions: Array.isArray(s.questions) ? s.questions.map(function (q) {
                    const opts = Array.isArray(q.options) && q.options.length >= 2
                        ? q.options.slice()
                        : ['选项 A', '选项 B'];
                    return {
                        id: q.id || uid('svq'),
                        type: q.type === 'checkbox' ? 'checkbox' : 'radio',
                        label: q.label || '',
                        required: q.required !== false,
                        options: opts
                    };
                }) : [],
                autoReplyCount: Number(s.autoReplyCount) || 0,
                createdAt: s.createdAt || Date.now(),
                updatedAt: s.updatedAt || s.createdAt || Date.now()
            };
        });
        window.surveys = surveys;
        window.surveyAnswers = answers;
    };

    /* ---------------- 供 core.js 调用：系统随机作答 ---------------- */

    // 是否已达到系统自动回复上限
    function reachedLimit(s) {
        return (Number(s && s.autoReplyCount) || 0) >= AUTO_REPLY_LIMIT;
    }

    // 纯查询：是否还有「能自动回复」的问卷（不抽题、不写结果统计）。
    // 每份问卷累计最多 3 次，达到上限后不再参与系统自动回复，避免问卷刷屏。
    window.hasAvailableSurvey = function () {
        return surveys.some(function (s) {
            if (!s || reachedLimit(s) || !Array.isArray(s.questions)) return false;
            return s.questions.some(function (q) {
                return q && Array.isArray(q.options) && q.options.length >= 2;
            });
        });
    };

    // 系统成功发出一张问卷卡片后调用：累计次数 +1 并持久化（先记后发，避免并发超发）
    window.markSurveyAutoReplied = function (surveyId) {
        const s = surveys.find(function (x) { return x.id === surveyId; });
        if (!s) return;
        s.autoReplyCount = (Number(s.autoReplyCount) || 0) + 1;
        try {
            renderManageList();
            renderPublishPreview();
        } catch (e) {}
        return saveSurveys();
    };

    window.getRandomSurveyCard = function (surveyId) {
        if (!surveys.length) return null;
        // 指定问卷时只从该问卷抽题（手动发布，不受次数上限限制）；
        // 否则只从「未达自动回复上限」的问卷里随机选一份（系统自动回复场景）
        let survey;
        if (surveyId) {
            survey = surveys.find(function (s) { return s.id === surveyId; });
            if (!survey) return null;
        } else {
            const pool = surveys.filter(function (s) {
                if (!s || reachedLimit(s) || !Array.isArray(s.questions)) return false;
                return s.questions.some(function (q) {
                    return q && Array.isArray(q.options) && q.options.length >= 2;
                });
            });
            if (!pool.length) return null;
            survey = pool[Math.floor(Math.random() * pool.length)];
        }
        if (!survey || !survey.questions || !survey.questions.length) return null;
        const q = survey.questions[Math.floor(Math.random() * survey.questions.length)];
        if (!q || !Array.isArray(q.options) || q.options.length < 2) return null;

        const options = q.options.slice();
        let selected = [];
        if (q.type === 'checkbox') {
            // 多选：每个选项独立 50% 概率被勾选，保证至少勾 1 个
            options.forEach(function (_, i) {
                if (Math.random() < 0.5) selected.push(i);
            });
            if (!selected.length) selected = [Math.floor(Math.random() * options.length)];
        } else {
            // 单选：每个选项被选中的概率完全均等
            selected = [Math.floor(Math.random() * options.length)];
        }

        // 系统随机作答写入结果统计（标注来源，供结果页 / CSV 查看）
        const valueMap = {};
        if (q.type === 'checkbox') {
            valueMap[q.id] = selected.map(function (i) { return options[i]; });
        } else {
            valueMap[q.id] = options[selected[0]];
        }
        answers.push({
            id: uid('sva'),
            surveyId: survey.id,
            respondent: '系统作答',
            source: 'system',
            answers: valueMap,
            submittedAt: Date.now()
        });
        saveAnswers();

        return {
            surveyId: survey.id,
            surveyTitle: survey.title || '问卷',
            question: q.label || '',
            type: q.type === 'checkbox' ? 'checkbox' : 'radio',
            options: options,
            selected: selected
        };
    };

    // 主动发布：抽取指定问卷的一题 → 随机作答 → 发到聊天框
    async function publishToChat(surveyId) {
        const selectEl = $('sv-fill-select');
        // 只接受字符串 id；避免 click 事件对象等被误当成问卷 id
        if (typeof surveyId !== 'string') surveyId = '';
        let id = surveyId || fillSurveyId || (selectEl && selectEl.value) || '';
        let survey = id ? surveys.find(function (s) { return s.id === id; }) : null;
        // 兜底：选中的 id 失效（如数据重载后）时，自动用第一份问卷，不要直接报错
        if (!survey && surveys.length) {
            survey = surveys[0];
            id = survey.id;
            fillSurveyId = id;
            if (selectEl) selectEl.value = id;
        }
        if (!survey) {
            notify('请先创建一份问卷', 'warning');
            return;
        }
        const card = window.getRandomSurveyCard(id);
        if (!card) {
            notify('这份问卷还没有可作答的题目', 'warning');
            return;
        }
        await saveAnswers();
        if (typeof window._publishSurveyCard === 'function') {
            window._publishSurveyCard(card);
        } else {
            notify('发布失败：聊天模块未就绪', 'error');
            return;
        }
        // 关闭问卷弹窗，回到聊天查看
        const modal = $('survey-modal');
        if (modal && typeof hideModal === 'function') hideModal(modal);
        notify('已发布到聊天，系统已随机作答', 'success');
    }

    /* ---------------- 创建问卷 ---------------- */

    function renderBuilder() {
        const list = $('sv-question-list');
        if (!list) return;
        if (!draftQuestions.length) {
            list.innerHTML = '<div class="nf-empty">还没有题目，点「添加题目」开始吧</div>';
            return;
        }
        list.innerHTML = draftQuestions.map(function (q, index) {
            const options = Array.isArray(q.options) && q.options.length ? q.options : ['选项 A', '选项 B'];
            const optionsHtml = options.map(function (opt, i) {
                return '<div class="sv-q-option-row">' +
                    '<textarea rows="2" class="modal-textarea nf-input sv-q-option" data-idx="' + i + '" placeholder="选项 ' + (i + 1) + '">' + escapeHtml(opt) + '</textarea>' +
                    (options.length > 2
                        ? '<button type="button" class="nf-icon-btn danger sv-remove-option" data-idx="' + i + '" title="删除选项"><i class="fas fa-times"></i></button>'
                        : '') +
                    '</div>';
            }).join('');
            return '' +
                '<div class="sv-q-builder" data-id="' + escapeHtml(q.id) + '">' +
                '<div class="sv-q-head">' +
                '<span>题目 ' + (index + 1) + '</span>' +
                '<button type="button" class="nf-icon-btn danger sv-q-remove" title="删除题目"><i class="fas fa-trash"></i></button>' +
                '</div>' +
                '<textarea rows="2" class="modal-textarea nf-input sv-q-label" placeholder="题目内容">' + escapeHtml(q.label) + '</textarea>' +
                '<div class="sv-q-type-row">' +
                '<label class="sv-type-label"><input type="radio" class="sv-q-type" name="sv_type_' + escapeHtml(q.id) + '" value="radio"' + (q.type !== 'checkbox' ? ' checked' : '') + '> 单选</label>' +
                '<label class="sv-type-label"><input type="radio" class="sv-q-type" name="sv_type_' + escapeHtml(q.id) + '" value="checkbox"' + (q.type === 'checkbox' ? ' checked' : '') + '> 多选</label>' +
                '</div>' +
                '<div class="sv-q-options">' + optionsHtml + '</div>' +
                '<button type="button" class="nf-btn soft small sv-add-option"><i class="fas fa-plus"></i> 添加选项</button>' +
                '</div>';
        }).join('');
    }

    function syncDraftFromDom() {
        const list = $('sv-question-list');
        if (!list) return;
        list.querySelectorAll('.sv-q-builder').forEach(function (row) {
            const q = draftQuestions.find(function (item) { return item.id === row.dataset.id; });
            if (!q) return;
            const labelEl = row.querySelector('.sv-q-label');
            if (labelEl) q.label = labelEl.value.trim();
            const typeEl = row.querySelector('.sv-q-type:checked');
            if (typeEl) q.type = typeEl.value;
            const optionEls = row.querySelectorAll('.sv-q-option');
            if (optionEls.length) {
                q.options = Array.prototype.map.call(optionEls, function (el) { return el.value.trim(); });
            }
        });
    }

    function clearBuilder() {
        editingSurveyId = null;
        draftQuestions = [];
        const titleEl = $('sv-title');
        const descEl = $('sv-desc');
        if (titleEl) titleEl.value = '';
        if (descEl) descEl.value = '';
        renderBuilder();
        updateSaveButton();
    }

    function updateSaveButton() {
        const btn = $('sv-save-survey');
        if (btn) btn.innerHTML = editingSurveyId
            ? '<i class="fas fa-check"></i> 更新问卷'
            : '<i class="fas fa-save"></i> 发布问卷';
    }

    function handleAddQuestion() {
        syncDraftFromDom();
        draftQuestions.push({
            id: uid('svq'),
            type: 'radio',
            label: '',
            required: true,
            options: ['选项 A', '选项 B']
        });
        renderBuilder();
        const list = $('sv-question-list');
        if (list) {
            const last = list.querySelector('.sv-q-builder:last-child .sv-q-label');
            if (last) last.focus();
        }
    }

    async function handleSaveSurvey() {
        syncDraftFromDom();
        const titleEl = $('sv-title');
        const descEl = $('sv-desc');
        const title = (titleEl && titleEl.value || '').trim();
        const description = (descEl && descEl.value || '').trim();

        if (!title) {
            notify('请填写问卷标题', 'warning');
            if (titleEl) titleEl.focus();
            return;
        }
        if (!draftQuestions.length) {
            notify('请至少添加一道题目', 'warning');
            return;
        }
        for (let i = 0; i < draftQuestions.length; i++) {
            const q = draftQuestions[i];
            if (!q.label) {
                notify('第 ' + (i + 1) + ' 题的题目标题不能为空', 'warning');
                return;
            }
            const options = (q.options || []).filter(function (o) { return !!o; });
            if (options.length < 2) {
                notify('第 ' + (i + 1) + ' 题至少需要提供 2 个选项', 'warning');
                return;
            }
            if (new Set(options).size !== options.length) {
                notify('第 ' + (i + 1) + ' 题的选项不能重复', 'warning');
                return;
            }
            q.options = options;
        }

        const now = Date.now();
        const wasEditing = !!editingSurveyId;
        const questions = draftQuestions.map(function (q) {
            return {
                id: q.id,
                type: q.type === 'checkbox' ? 'checkbox' : 'radio',
                label: q.label,
                required: true,
                options: q.options.slice()
            };
        });

        let savedId;
        if (wasEditing) {
            savedId = editingSurveyId;
            const target = surveys.find(function (s) { return s.id === savedId; });
            if (target) {
                target.title = title;
                target.description = description;
                target.questions = questions;
                target.updatedAt = now;
            }
        } else {
            savedId = uid('sv');
            surveys.push({
                id: savedId,
                autoReplyCount: 0,
                title: title,
                description: description,
                questions: questions,
                createdAt: now,
                updatedAt: now
            });
            resultSurveyId = savedId;
        }
        fillSurveyId = savedId;

        await saveSurveys();
        clearBuilder();
        renderSurveySelects();
        renderManageList();
        // 保存后跳到「发布到聊天」页，由用户确认后再点按钮发布
        switchTab('fill');
        notify(wasEditing ? '问卷已更新，请在「发布到聊天」页发布' : '问卷已创建，请在「发布到聊天」页发布', 'success');
    }

    function editSurvey(id) {
        const survey = surveys.find(function (s) { return s.id === id; });
        if (!survey) return;
        editingSurveyId = survey.id;
        const titleEl = $('sv-title');
        const descEl = $('sv-desc');
        if (titleEl) titleEl.value = survey.title;
        if (descEl) descEl.value = survey.description;
        draftQuestions = survey.questions.map(function (q) {
            return {
                id: q.id,
                type: q.type === 'checkbox' ? 'checkbox' : 'radio',
                label: q.label,
                required: true,
                options: Array.isArray(q.options) && q.options.length ? q.options.slice() : ['选项 A', '选项 B']
            };
        });
        renderBuilder();
        updateSaveButton();
        switchTab('create');
    }

    async function deleteSurvey(id) {
        const survey = surveys.find(function (s) { return s.id === id; });
        if (!survey) return;
        const count = answers.filter(function (a) { return a.surveyId === id; }).length;
        if (!confirm('确定删除问卷「' + survey.title + '」吗？\n\n该问卷的 ' + count + ' 份回答也会一起删除，此操作不可撤销。')) return;
        surveys = surveys.filter(function (s) { return s.id !== id; });
        answers = answers.filter(function (a) { return a.surveyId !== id; });
        await saveSurveys();
        await saveAnswers();
        if (editingSurveyId === id) clearBuilder();
        if (fillSurveyId === id) fillSurveyId = '';
        if (resultSurveyId === id) resultSurveyId = '';
        renderSurveySelects();
        renderManageList();
        notify('问卷已删除', 'success');
    }

    function renderManageList() {
        const listEl = $('sv-manage-list');
        if (!listEl) return;
        if (!surveys.length) {
            listEl.innerHTML = '<div class="nf-empty">还没有问卷</div>';
            return;
        }
        listEl.innerHTML = '<div class="sv-manage-title-label">已发布的问卷</div>' + surveys.map(function (s) {
            const count = answers.filter(function (a) { return a.surveyId === s.id; }).length;
            const autoCount = Number(s.autoReplyCount) || 0;
            const autoLabel = autoCount >= AUTO_REPLY_LIMIT
                ? '系统已回复 ' + autoCount + '/' + AUTO_REPLY_LIMIT + ' 次（已达上限，不再自动回复）'
                : '系统已回复 ' + autoCount + '/' + AUTO_REPLY_LIMIT + ' 次';
            return '' +
                '<div class="sv-manage-item" data-id="' + escapeHtml(s.id) + '">' +
                '<div class="sv-manage-main">' +
                '<div class="sv-manage-name">' + escapeHtml(s.title) + '</div>' +
                '<div class="sv-manage-meta">' + s.questions.length + ' 道题 · ' + count + ' 份回答 · ' + autoLabel + '</div>' +
                '</div>' +
                '<div class="fc-list-actions">' +
                '<button type="button" class="nf-icon-btn" data-action="edit" title="编辑"><i class="fas fa-pen"></i></button>' +
                '<button type="button" class="nf-icon-btn danger" data-action="delete" title="删除"><i class="fas fa-trash"></i></button>' +
                '</div></div>';
        }).join('');
    }

    /* ---------------- 填写问卷 ---------------- */

    function renderSurveySelects() {
        const fillSelect = $('sv-fill-select');
        const resultSelect = $('sv-result-select');
        const options = surveys.length
            ? surveys.map(function (s) {
                return '<option value="' + escapeHtml(s.id) + '">' + escapeHtml(s.title) + '</option>';
            }).join('')
            : '<option value="">暂无问卷</option>';

        if (fillSelect) {
            fillSelect.innerHTML = options;
            if (surveys.some(function (s) { return s.id === fillSurveyId; })) fillSelect.value = fillSurveyId;
            else fillSurveyId = surveys.length ? surveys[0].id : '';
            if (fillSurveyId) fillSelect.value = fillSurveyId;
        }
        if (resultSelect) {
            resultSelect.innerHTML = options;
            if (surveys.some(function (s) { return s.id === resultSurveyId; })) resultSelect.value = resultSurveyId;
            else resultSurveyId = surveys.length ? surveys[0].id : '';
            if (resultSurveyId) resultSelect.value = resultSurveyId;
        }
        renderFillForm();
        renderResultsList();
        renderPublishPreview();
    }

    function renderPublishPreview() {
        const box = $('sv-publish-preview');
        if (!box) return;
        const survey = surveys.find(function (s) { return s.id === fillSurveyId; });
        if (!survey) {
            box.innerHTML = '';
            return;
        }
        const qCount = survey.questions.length;
        const optCount = survey.questions.reduce(function (n, q) {
            return n + (Array.isArray(q.options) ? q.options.length : 0);
        }, 0);
        const multi = survey.questions.some(function (q) { return q.type === 'checkbox'; });
        const autoCount = Number(survey.autoReplyCount) || 0;
        const autoLabel = autoCount >= AUTO_REPLY_LIMIT
            ? ' · 系统自动回复已达 ' + AUTO_REPLY_LIMIT + ' 次上限'
            : ' · 系统还可自动回复 ' + (AUTO_REPLY_LIMIT - autoCount) + ' 次';
        box.innerHTML = '<div class="sv-preview-title">' + escapeHtml(survey.title) + '</div>' +
            '<div class="sv-preview-meta">' + qCount + ' 道题 · 共 ' + optCount + ' 个选项 · ' +
            (multi ? '含多选' : '全单选') + autoLabel + '</div>' +
            '<div class="sv-preview-qs">' + survey.questions.map(function (q, i) {
                return '<div class="sv-preview-q"><b>' + (i + 1) + '.</b> ' + escapeHtml(q.label) + '</div>';
            }).join('') + '</div>';
    }

    function renderQuestionInput(q) {
        const qid = escapeHtml(q.id);
        const required = q.required ? '<span class="sv-req">*</span>' : '';
        let control = '';

        if (q.type === 'textarea') {
            control = '<textarea class="modal-textarea nf-input sv-answer" data-qid="' + qid + '" rows="3"></textarea>';
        } else if (q.type === 'radio') {
            control = '<div class="sv-options">' + q.options.map(function (opt) {
                return '<label class="sv-option"><input type="radio" name="sv_q_' + qid + '" class="sv-answer" data-qid="' + qid + '" value="' + escapeHtml(opt) + '">' +
                    '<span>' + escapeHtml(opt) + '</span></label>';
            }).join('') + '</div>';
        } else if (q.type === 'checkbox') {
            control = '<div class="sv-options">' + q.options.map(function (opt) {
                return '<label class="sv-option"><input type="checkbox" name="sv_q_' + qid + '" class="sv-answer" data-qid="' + qid + '" value="' + escapeHtml(opt) + '">' +
                    '<span>' + escapeHtml(opt) + '</span></label>';
            }).join('') + '</div>';
        } else {
            control = '<input type="text" class="modal-input nf-input sv-answer" data-qid="' + qid + '" placeholder="请输入">';
        }

        return '<div class="sv-q" data-qid="' + qid + '">' +
            '<div class="sv-q-label-text">' + escapeHtml(q.label) + required + '</div>' + control + '</div>';
    }

    function renderFillForm() {
        const formEl = $('sv-fill-form');
        const emptyEl = $('sv-fill-empty');
        const submitWrap = $('sv-submit-wrap');
        if (!formEl) return;
        const survey = surveys.find(function (s) { return s.id === fillSurveyId; });
        if (!survey) {
            formEl.innerHTML = '';
            if (emptyEl) emptyEl.classList.remove('nf-hidden');
            if (submitWrap) submitWrap.style.display = 'none';
            return;
        }
        if (emptyEl) emptyEl.classList.add('nf-hidden');
        if (submitWrap) submitWrap.style.display = 'flex';
        formEl.innerHTML = '' +
            '<div class="sv-respondent">' +
            '<input type="text" id="sv-respondent" class="modal-input nf-input" placeholder="你的称呼（可选）">' +
            '</div>' +
            (survey.description ? '<div class="sv-desc">' + escapeHtml(survey.description) + '</div>' : '') +
            survey.questions.map(renderQuestionInput).join('') +
            '<div id="sv-fill-success" class="sv-success nf-hidden"><i class="fas fa-check-circle"></i> 提交成功，谢谢你！</div>';
    }

    async function handleSubmitSurvey() {
        const survey = surveys.find(function (s) { return s.id === fillSurveyId; });
        const formEl = $('sv-fill-form');
        if (!survey || !formEl) return;

        const valueMap = {};
        formEl.querySelectorAll('.sv-answer').forEach(function (el) {
            const qid = el.dataset.qid;
            if (el.type === 'checkbox') {
                if (!valueMap[qid]) valueMap[qid] = [];
                if (el.checked) valueMap[qid].push(el.value);
            } else if (el.type === 'radio') {
                if (el.checked) valueMap[qid] = el.value;
            } else {
                valueMap[qid] = (el.value || '').trim();
            }
        });

        const invalidIds = [];
        survey.questions.forEach(function (q) {
            if (!q.required) return;
            const v = valueMap[q.id];
            const empty = Array.isArray(v) ? v.length === 0 : !v;
            if (empty) invalidIds.push(q.id);
        });

        formEl.querySelectorAll('.sv-q').forEach(function (row) {
            row.classList.toggle('invalid', invalidIds.indexOf(row.dataset.qid) !== -1);
        });
        if (invalidIds.length) {
            notify('请完成标记为 * 的必填题目', 'warning');
            const first = formEl.querySelector('.sv-q.invalid');
            if (first) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
            return;
        }

        const respondentEl = $('sv-respondent');
        answers.push({
            id: uid('sva'),
            surveyId: survey.id,
            respondent: (respondentEl && respondentEl.value || '').trim(),
            answers: valueMap,
            submittedAt: Date.now()
        });
        await saveAnswers();
        renderFillForm();
        renderResultsList();
        renderManageList();
        const success = $('sv-fill-success');
        if (success) {
            success.classList.remove('nf-hidden');
            success.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        notify('答卷已提交', 'success');
    }

    /* ---------------- 查看结果 ---------------- */

    function answersFor(id) {
        return answers.filter(function (a) { return a.surveyId === id; })
            .sort(function (a, b) { return b.submittedAt - a.submittedAt; });
    }

    function renderResultsList() {
        const listEl = $('sv-results-list');
        if (!listEl) return;
        const survey = surveys.find(function (s) { return s.id === resultSurveyId; });
        if (!survey) {
            listEl.innerHTML = '<div class="nf-empty">还没有可查看结果的问卷</div>';
            return;
        }
        const rows = answersFor(survey.id);
        if (!rows.length) {
            listEl.innerHTML = '<div class="nf-empty">这份问卷还没有收到回答</div>';
            return;
        }
        listEl.innerHTML = rows.map(function (a) {
            const isSystem = a.source === 'system';
            const questionsHtml = survey.questions.map(function (q) {
                let v = a.answers ? a.answers[q.id] : '';
                if (Array.isArray(v)) v = v.join('、');
                return '<div class="sv-result-row">' +
                    '<span class="sv-result-q">' + escapeHtml(q.label) + '</span>' +
                    '<span class="sv-result-v">' + escapeHtml(v || '—') + '</span></div>';
            }).join('');
            const who = isSystem
                ? '<span class="sv-source-badge">系统作答</span>'
                : escapeHtml(a.respondent || '匿名填写');
            return '<div class="sv-result-card' + (isSystem ? ' is-system' : '') + '">' +
                '<div class="sv-result-head">' +
                '<span>' + who + '</span>' +
                '<span>' + formatTime(a.submittedAt) + '</span>' +
                '</div>' + questionsHtml + '</div>';
        }).join('');
    }

    function csvCell(value) {
        return '"' + String(value == null ? '' : value).replace(/"/g, '""') + '"';
    }

    function exportCsv() {
        const survey = surveys.find(function (s) { return s.id === resultSurveyId; });
        if (!survey) {
            notify('请先选择一份问卷', 'warning');
            return;
        }
        const rows = answersFor(survey.id);
        if (!rows.length) {
            notify('这份问卷还没有回答可导出', 'warning');
            return;
        }
        const header = ['填写者', '来源', '提交时间'].concat(survey.questions.map(function (q) { return q.label; }));
        const lines = [header.map(csvCell).join(',')];
        rows.forEach(function (a) {
            const source = a.source === 'system' ? '系统随机作答' : '人工填写';
            const values = [(a.respondent || '匿名') + (a.source === 'system' ? '（系统）' : ''), source, formatTime(a.submittedAt)];
            survey.questions.forEach(function (q) {
                let v = a.answers ? a.answers[q.id] : '';
                if (Array.isArray(v)) v = v.join('、');
                values.push(v == null ? '' : v);
            });
            lines.push(values.map(csvCell).join(','));
        });
        const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = (survey.title.replace(/[\\/:*?"<>|]/g, '_') || '问卷') + '-结果.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
        notify('CSV 已导出', 'success');
    }

    async function clearResults() {
        const survey = surveys.find(function (s) { return s.id === resultSurveyId; });
        if (!survey) {
            notify('请先选择一份问卷', 'warning');
            return;
        }
        const count = answersFor(survey.id).length;
        if (!count) {
            notify('这份问卷还没有回答', 'info');
            return;
        }
        if (!confirm('确定清空问卷「' + survey.title + '」的 ' + count + ' 份回答吗？\n\n问卷题目会保留，此操作不可撤销。')) return;
        answers = answers.filter(function (a) { return a.surveyId !== survey.id; });
        await saveAnswers();
        renderResultsList();
        renderManageList();
        notify('回答已清空', 'success');
    }

    function switchTab(tab) {
        document.querySelectorAll('#survey-modal .nf-tab').forEach(function (btn) {
            btn.classList.toggle('active', btn.dataset.tab === tab);
        });
        ['fill', 'create', 'results'].forEach(function (name) {
            const view = $('sv-' + name + '-view');
            if (view) view.classList.toggle('nf-hidden', name !== tab);
        });
        if (tab === 'results') renderResultsList();
        if (tab === 'create') renderManageList();
    }

    window.initSurveyListeners = function () {
        const modal = $('survey-modal');
        const entry = $('survey-function');

        if (entry && !entry.dataset.initialized) {
            entry.dataset.initialized = 'true';
            const newBtn = entry.cloneNode(true);
            entry.parentNode.replaceChild(newBtn, entry);
            newBtn.addEventListener('click', function () {
                const adv = $('advanced-modal');
                if (adv) hideModal(adv);
                setTimeout(function () {
                    renderSurveySelects();
                    renderManageList();
                    renderBuilder();
                    switchTab('create');
                    if (modal) showModal(modal);
                }, 150);
            });
        }

        const closeBtn = $('sv-close-btn');
        if (closeBtn && !closeBtn.dataset.initialized) {
            closeBtn.dataset.initialized = 'true';
            closeBtn.addEventListener('click', function () {
                if (modal) hideModal(modal);
            });
        }

        document.querySelectorAll('#survey-modal .nf-tab').forEach(function (btn) {
            if (btn.dataset.initialized) return;
            btn.dataset.initialized = 'true';
            btn.addEventListener('click', function () { switchTab(btn.dataset.tab); });
        });

        const fillSelect = $('sv-fill-select');
        if (fillSelect && !fillSelect.dataset.initialized) {
            fillSelect.dataset.initialized = 'true';
            fillSelect.addEventListener('change', function (e) {
                fillSurveyId = e.target.value;
                renderFillForm();
                renderPublishPreview();
            });
        }
        const resultSelect = $('sv-result-select');
        if (resultSelect && !resultSelect.dataset.initialized) {
            resultSelect.dataset.initialized = 'true';
            resultSelect.addEventListener('change', function (e) {
                resultSurveyId = e.target.value;
                renderResultsList();
            });
        }
        const publishBtn = $('sv-publish');
        if (publishBtn && !publishBtn.dataset.initialized) {
            publishBtn.dataset.initialized = 'true';
            // 必须用包装函数：直接绑定会把 click 事件对象当成 surveyId 传入，导致「问卷不存在」
            publishBtn.addEventListener('click', function (e) {
                if (e && typeof e.preventDefault === 'function') e.preventDefault();
                publishToChat();
            });
        }
        const submitBtn = $('sv-submit');
        if (submitBtn && !submitBtn.dataset.initialized) {
            submitBtn.dataset.initialized = 'true';
            submitBtn.addEventListener('click', handleSubmitSurvey);
        }

        const addQBtn = $('sv-add-question');
        if (addQBtn && !addQBtn.dataset.initialized) {
            addQBtn.dataset.initialized = 'true';
            addQBtn.addEventListener('click', handleAddQuestion);
        }
        const saveSurveyBtn = $('sv-save-survey');
        if (saveSurveyBtn && !saveSurveyBtn.dataset.initialized) {
            saveSurveyBtn.dataset.initialized = 'true';
            saveSurveyBtn.addEventListener('click', handleSaveSurvey);
        }
        const clearBuilderBtn = $('sv-clear-builder');
        if (clearBuilderBtn && !clearBuilderBtn.dataset.initialized) {
            clearBuilderBtn.dataset.initialized = 'true';
            clearBuilderBtn.addEventListener('click', function () {
                if (draftQuestions.length && !confirm('确定清空当前编辑内容吗？')) return;
                clearBuilder();
            });
        }

        const builderList = $('sv-question-list');
        if (builderList && !builderList.dataset.initialized) {
            builderList.dataset.initialized = 'true';
            builderList.addEventListener('input', function (e) {
                const row = e.target.closest('.sv-q-builder');
                if (!row) return;
                const q = draftQuestions.find(function (item) { return item.id === row.dataset.id; });
                if (!q) return;
                if (e.target.classList.contains('sv-q-label')) q.label = e.target.value.trim();
                if (e.target.classList.contains('sv-q-option')) {
                    const idx = Number(e.target.dataset.idx);
                    if (!isNaN(idx) && q.options[idx] !== undefined) q.options[idx] = e.target.value.trim();
                }
            });
            builderList.addEventListener('change', function (e) {
                if (!e.target.classList.contains('sv-q-type')) return;
                syncDraftFromDom();
                renderBuilder();
            });
            builderList.addEventListener('click', function (e) {
                const row = e.target.closest('.sv-q-builder');
                if (!row) return;
                const q = draftQuestions.find(function (item) { return item.id === row.dataset.id; });
                if (!q) return;
                if (e.target.closest('.sv-q-remove')) {
                    draftQuestions = draftQuestions.filter(function (item) { return item.id !== q.id; });
                    renderBuilder();
                    return;
                }
                if (e.target.closest('.sv-add-option')) {
                    syncDraftFromDom();
                    q.options.push('选项 ' + (q.options.length + 1));
                    renderBuilder();
                    return;
                }
                const removeOpt = e.target.closest('.sv-remove-option');
                if (removeOpt) {
                    syncDraftFromDom();
                    const idx = Number(removeOpt.dataset.idx);
                    if (!isNaN(idx) && q.options.length > 2) {
                        q.options.splice(idx, 1);
                        renderBuilder();
                    }
                }
            });
        }

        const manageList = $('sv-manage-list');
        if (manageList && !manageList.dataset.initialized) {
            manageList.dataset.initialized = 'true';
            manageList.addEventListener('click', function (e) {
                const btn = e.target.closest('button[data-action]');
                if (!btn) return;
                const row = btn.closest('.sv-manage-item');
                if (!row) return;
                if (btn.dataset.action === 'edit') editSurvey(row.dataset.id);
                else if (btn.dataset.action === 'delete') deleteSurvey(row.dataset.id);
            });
        }

        const exportBtn = $('sv-export-csv');
        if (exportBtn && !exportBtn.dataset.initialized) {
            exportBtn.dataset.initialized = 'true';
            exportBtn.addEventListener('click', exportCsv);
        }
        const clearResultsBtn = $('sv-clear-results');
        if (clearResultsBtn && !clearResultsBtn.dataset.initialized) {
            clearResultsBtn.dataset.initialized = 'true';
            clearResultsBtn.addEventListener('click', clearResults);
        }
    };
})();
