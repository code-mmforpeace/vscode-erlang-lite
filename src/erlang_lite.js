// Lightweight Erlang diagnostics + local symbol helpers (VSCode extension MVP)
// Pure JS: no VSCode dependency, can also be unit-tested standalone.

const MAX_ANALYSIS_CHARS = 4000000;
const MAX_VARIABLE_DIAGS = 250;

function sanitize(text) {
    const out = [];
    let i = 0;
    const n = text.length;
    while (i < n) {
        const ch = text[i];
        if (ch === "%") {
            while (i < n && text[i] !== "\n") { out.push(" "); i++; }
            continue;
        }
        if (ch === "$") {
            const nx = text[i + 1];
            if (nx === "\\" && i + 2 < n) {
                out.push(" ", " ", " ");
                i += 3;
                continue;
            }
            if (nx !== undefined) {
                out.push(" ", nx === "\n" ? "\n" : " ");
                i += 2;
                continue;
            }
        }
        if (ch === "'" || ch === '"') {
            const q = ch;
            out.push(" ");
            i++;
            while (i < n) {
                const c = text[i];
                if (c === "\\") {
                    out.push(" ");
                    i++;
                    if (i < n) {
                        out.push(text[i] === "\n" ? "\n" : " ");
                        i++;
                    }
                    continue;
                }
                if (c === q) { out.push(" "); i++; break; }
                out.push(c === "\n" ? "\n" : " ");
                i++;
            }
            continue;
        }
        out.push(ch);
        i++;
    }
    return out.join("");
}

function buildLineStarts(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i++) {
        if (text[i] === "\n") starts.push(i + 1);
    }
    return starts;
}

function offsetToPos(starts, idx) {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= idx) lo = mid; else hi = mid - 1;
    }
    return { line: lo, col: idx - starts[lo] };
}

function isInToken(ch) {
    return ch !== undefined && /[A-Za-z0-9_@']/.test(ch);
}

function skipTok(san, idx) {
    const prev = san[idx - 1];
    if (prev === "?" || prev === "#" || prev === "$" || prev === "@") return true;
    if (isInToken(prev)) return true;
    return false;
}

function tokenize(san, start, end) {
    const res = [];
    const re = /[A-Z_][A-Za-z0-9_@']*/g;
    const s = san.slice(start, end);
    let m;
    while ((m = re.exec(s)) !== null) {
        const g = start + m.index;
        res.push({ name: m[0], index: g, end: g + m[0].length });
    }
    return res;
}

function skipName(name) {
    return !name || name.length === 0 || name[0] === "_";
}

function emitDiag(list, starts, idx, endIdx, message, severity) {
    const p = offsetToPos(starts, idx);
    const q = offsetToPos(starts, Math.max(idx, endIdx));
    list.push({
        line: p.line,
        col: p.col,
        endLine: q.line,
        endCol: p.line === q.line ? q.col : p.col + Math.max(1, endIdx - idx),
        message,
        severity,
    });
}

function checkBrackets(san, starts, diags) {
    const pairs = { "(": ")", "[": "]", "{": "}" };
    const closes = { ")": "(", "]": "[", "}": "{" };
    const stack = [];
    for (let i = 0; i < san.length; i++) {
        const ch = san[i];
        if (pairs[ch]) {
            stack.push({ ch, i });
        } else if (closes[ch]) {
            if (stack.length === 0) {
                emitDiag(diags, starts, i, i + 1, "语法错误：多余的 '" + ch + "'", "error");
                continue;
            }
            const top = stack[stack.length - 1];
            if (pairs[top.ch] === ch) {
                stack.pop();
            } else {
                let found = -1;
                for (let k = stack.length - 1; k >= 0; k--) {
                    if (pairs[stack[k].ch] === ch) { found = k; break; }
                }
                if (found >= 0) {
                    const open = stack[found];
                    for (let k = stack.length - 1; k >= found; k--) {
                        const o = stack[k];
                        emitDiag(diags, starts, o.i, o.i + 1,
                            "语法错误：'" + o.ch + "' 没有匹配的 '" + pairs[o.ch] + "'", "error");
                    }
                    stack.length = found;
                } else {
                    emitDiag(diags, starts, i, i + 1,
                        "语法错误：多余的 '" + ch + "'（与前面的 '" + top.ch + "' 不匹配）", "error");
                }
            }
        }
    }
    for (let k = stack.length - 1; k >= 0; k--) {
        const o = stack[k];
        emitDiag(diags, starts, o.i, o.i + 1,
            "语法错误：'" + o.ch + "' 没有匹配的 '" + pairs[o.ch] + "'", "error");
    }
}

function checkKeyWords(san, starts, diags) {
    const attrRanges = [];
    let inAttr = false, attrStart = 0, pos = 0;
    while (pos <= san.length) {
        let le = san.indexOf("\n", pos);
        if (le < 0) le = san.length;
        const line = san.slice(pos, le);
        if (!inAttr && /^-[a-z]/.test(line)) { inAttr = true; attrStart = pos; }
        if (inAttr && /\.\s*$/.test(line)) {
            attrRanges.push([attrStart, le]);
            inAttr = false;
        }
        if (le >= san.length) break;
        pos = le + 1;
    }
    function inAttrAt(idx) {
        for (const [s, e] of attrRanges) if (idx >= s && idx <= e) return true;
        return false;
    }
    const re = /\b(case|try|if|begin|receive|fun|end)\b/g;
    const stack = [];
    let m;
    while ((m = re.exec(san)) !== null) {
        const word = m[1];
        const idx = m.index;
        if (inAttrAt(idx)) continue;
        if (skipKeyTok(san, idx, word)) continue;
        if (word === "end") {
            if (stack.length === 0) {
                emitDiag(diags, starts, idx, idx + 3, "语法错误：多余的 end（没有对应的 case/try/if/begin/receive/fun）", "error");
            } else {
                stack.pop();
            }
            continue;
        }
        if (word === "fun") {
            let j = idx + 3;
            while (j < san.length && (san[j] === " " || san[j] === "\t" || san[j] === "\r" || san[j] === "\n")) j++;
            if (san[j] !== "(") continue;
            const closeIdx = findMatchingClose(san, j, "(", ")", san.length);
            if (closeIdx < 0) continue;
            let k = closeIdx + 1;
            while (k < san.length && (san[k] === " " || san[k] === "\t" || san[k] === "\r" || san[k] === "\n")) k++;
            const isArrow = san[k] === "-" && san[k + 1] === ">";
            const isWhen = san.slice(k, k + 4) === "when";
            if (!isArrow && !isWhen) continue;
            stack.push({ word, idx });
            continue;
        }
        stack.push({ word, idx });
    }
    for (let k = stack.length - 1; k >= 0; k--) {
        const o = stack[k];
        emitDiag(diags, starts, o.idx, o.idx + o.word.length,
            "语法错误：'" + o.word + "' 缺少对应的 end", "error");
    }
}

function skipKeyTok(san, idx, word) {
    let ls = idx;
    while (ls > 0 && san[ls - 1] !== "\n") ls--;
    const lineHead = san.slice(ls, idx);
    if (/^\s*-(spec|type|callback)\s+[a-z]/.test(lineHead)) return true;
    const prev = san[idx - 1];
    if (prev === "?" || prev === "#" || prev === "$" || prev === ":" || isInToken(prev)) return true;
    let j = idx + word.length;
    while (j < san.length && (san[j] === " " || san[j] === "\t")) j++;
    if (san[j] === "=") {
        const n = san[j + 1];
        if (n !== ":" && n !== "=" && n !== "<" && n !== ">" && n !== "/") return true;
    }
    return false;
}

function findMatchingOpen(san, closeIdx, openCh, closeCh, lowerBound) {
    let depth = 0;
    for (let i = closeIdx; i >= lowerBound; i--) {
        const c = san[i];
        if (c === closeCh) depth++;
        else if (c === openCh) {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function findMatchingClose(san, openIdx, openCh, closeCh, upperBound) {
    let depth = 0;
    for (let i = openIdx; i < upperBound; i++) {
        const c = san[i];
        if (c === openCh) depth++;
        else if (c === closeCh) {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function findFunctionBlocks(text, san) {
    const blocks = [];
    let blockStart = -1;
    let pos = 0;
    const n = san.length;
    while (pos <= n) {
        let lineEnd = san.indexOf("\n", pos);
        if (lineEnd < 0) lineEnd = n;
        const line = san.slice(pos, lineEnd);
        const isTopLevel = line.length > 0 && !/^\s/.test(line);
        if (isTopLevel) {
            const isHead = /^[a-z][A-Za-z0-9_@']*\s*\(/.test(line);
            const isDirective = /^-/.test(line);
            if (isHead) {
                if (blockStart >= 0) blocks.push({ start: blockStart, end: pos });
                blockStart = pos;
            } else if (isDirective) {
                if (blockStart >= 0) {
                    blocks.push({ start: blockStart, end: pos });
                    blockStart = -1;
                }
            }
        }
        if (lineEnd >= n) break;
        pos = lineEnd + 1;
    }
    if (blockStart >= 0) blocks.push({ start: blockStart, end: n });
    return blocks;
}

function addBinding(map, name, idx, endIdx, kind) {
    if (skipName(name)) return;
    const existing = map.get(name);
    if (!existing) {
        map.set(name, { name, index: idx, end: endIdx, kind });
        return;
    }
    const rank = { pattern: 0, param: 1, assignment: 2 };
    if ((rank[kind] || 0) > (rank[existing.kind] || 0)) {
        existing.index = idx;
        existing.end = endIdx;
        existing.kind = kind;
    }
}

function addPatternBindings(map, san, start, end, blockStart, kind) {
    const toks = tokenize(san, start, end);
    for (const t of toks) {
        const prev = san[t.index - 1];
        if (prev === "?" || prev === "#" || prev === "$" || prev === "@") continue;
        addBinding(map, t.name, t.index, t.end, kind);
    }
}

function findLastTopLevelSep(bs, rel, seps) {
    let depth = 0;
    for (let i = rel - 1; i >= 0; i--) {
        const c = bs[i];
        if (c === "}" || c === "]" || c === ")") { depth++; continue; }
        if (c === "{" || c === "[" || c === "(") {
            if (depth === 0) return -1;
            depth--;
            continue;
        }
        if (depth !== 0) continue;
        for (const sep of seps) {
            const st = i - sep.length + 1;
            if (st >= 0 && bs.slice(st, i + 1) === sep) {
                if (/^[a-z]+$/.test(sep)) {
                    if (isInToken(bs[st - 1]) || isInToken(bs[i + 1])) continue;
                }
                return i + 1;
            }
        }
    }
    return -1;
}

function findPatternWhenStart(bs, rel) {
    let depth = 0;
    for (let i = rel - 1; i >= 0; i--) {
        const c = bs[i];
        if (c === "}" || c === "]" || c === ")") { depth++; continue; }
        if (c === "{" || c === "[" || c === "(") {
            if (depth === 0) return -1;
            depth--;
            continue;
        }
        if (depth !== 0) continue;
        if (i >= 3 && bs.slice(i - 3, i + 1) === "when" && !isInToken(bs[i - 4]) && !isInToken(bs[i + 1])) return i - 3;
        if (c === "-" && bs[i + 1] === ">") return -1;
        if (c === "f" && i >= 1 && bs.slice(i - 1, i + 1) === "of" && !isInToken(bs[i - 2]) && !isInToken(bs[i + 1])) return -1;
    }
    return -1;
}

function parseFuctionBlockVariables(text, san, starts, block, diags) {
    const bs = san.slice(block.start, block.end);
    const bindings = new Map();

    // function head params
    const firstLineEnd = bs.indexOf("\n") >= 0 ? bs.indexOf("\n") : bs.length;
    const firstLine = bs.slice(0, firstLineEnd);
    const openLocal = firstLine.indexOf("(");
    if (openLocal >= 0) {
        const openAbs = block.start + openLocal;
        const closeAbs = findMatchingClose(san, openAbs, "(", ")", block.end);
        if (closeAbs > openAbs) {
            const toks = tokenize(san, openAbs + 1, closeAbs);
            for (const t of toks) {
                if (skipTok(san, t.index)) continue;
                addBinding(bindings, t.name, t.index, t.end, "param");
            }
        }
    }

    // simple assignments: Var = Expr (not ==, =:=, =<, =/=, etc.)
    const asgnRe = /([A-Z_][A-Za-z0-9_@']*)[ \t]*=(?![=:<>/])/g;
    let m;
    while ((m = asgnRe.exec(bs)) !== null) {
        const idx = block.start + m.index;
        const name = m[1];
        if (skipTok(san, idx) || skipName(name)) continue;
        addBinding(bindings, name, idx, idx + name.length, "assignment");
    }

    // destructuring patterns ending in } = Expr or ] = Expr
    const patRe = /[}\]]\s*=(?![=:<>/])/g;
    while ((m = patRe.exec(bs)) !== null) {
        const closeLocal = m.index;
        const closeAbs = block.start + closeLocal;
        const ch = san[closeAbs];
        const openCh = ch === "}" ? "{" : "[";
        const openAbs = findMatchingOpen(san, closeAbs, openCh, ch, block.start);
        if (openAbs >= 0) {
            addPatternBindings(bindings, san, openAbs + 1, closeAbs, block.start, "pattern");
        }
    }

    // patterns on the LHS of -> (case branches, fun heads, catch clauses)
    const arrowRe = /->/g;
    while ((m = arrowRe.exec(bs)) !== null) {
        const rel = m.index;
        const whenStart = findPatternWhenStart(bs, rel);
        const patternEnd = whenStart >= 0 ? whenStart : rel;
        let strong = findLastTopLevelSep(bs, patternEnd, [";", "->", ",", "of", "||"]);
        if (strong < 0) strong = 0;
        let ws = strong;
        let lhsEnd = patternEnd - 1;
        while (lhsEnd >= strong && /\s/.test(bs[lhsEnd])) lhsEnd--;
        if (lhsEnd >= strong) {
            const c = bs[lhsEnd];
            if (c === "}" || c === "]") {
                const openCh = c === "}" ? "{" : "[";
                const openAbs = findMatchingOpen(san, block.start + lhsEnd, openCh, c, block.start);
                if (openAbs >= 0) ws = Math.min(ws, openAbs - block.start);
            }
        }
        if (patternEnd > ws) {
            addPatternBindings(bindings, san, block.start + ws, block.start + patternEnd, block.start, "pattern");
        }
    }

    // bitstring assignment patterns: <<Id:64/big>> = Expr
    const bitPatRe = />>\s*=(?![=:<>/])/g;
    while ((m = bitPatRe.exec(bs)) !== null) {
        const closeLocal = m.index + 1;
        const openLocal = bs.lastIndexOf("<<", m.index);
        if (openLocal >= 0 && openLocal < m.index) {
            addPatternBindings(bindings, san, block.start + openLocal + 2, block.start + closeLocal, block.start, "pattern");
        }
    }

    const bitGenRe = /<<[^<>]*>>\s*<=/g;
    while ((m = bitGenRe.exec(bs)) !== null) {
        addPatternBindings(bindings, san, block.start + m.index + 2, block.start + m.index + m[0].length - 2, block.start, "pattern");
    }
    // patterns on the LHS of <- (list-comprehension generators)
    const genRe = /<-/g;
    while ((m = genRe.exec(bs)) !== null) {
        const rel = m.index;
        let strong = findLastTopLevelSep(bs, rel, [";", ",", "||", "->"]);
        if (strong < 0) strong = 0;
        let ws = strong;
        let lhsEnd = rel - 1;
        while (lhsEnd >= strong && /\s/.test(bs[lhsEnd])) lhsEnd--;
        if (lhsEnd >= strong) {
            const c = bs[lhsEnd];
            if (c === "}" || c === "]") {
                const openCh = c === "}" ? "{" : "[";
                const openAbs = findMatchingOpen(san, block.start + lhsEnd, openCh, c, block.start);
                if (openAbs >= 0) ws = Math.min(ws, openAbs - block.start);
            }
        }
        if (rel > ws) {
            addPatternBindings(bindings, san, block.start + ws, block.start + rel, block.start, "pattern");
        }
    }

    // token occurrence map
    const occ = new Map();
    const firstOcc = new Map();
    for (const t of tokenize(san, block.start, block.end)) {
        if (skipTok(san, t.index) || skipName(t.name)) continue;
        occ.set(t.name, (occ.get(t.name) || 0) + 1);
        if (!firstOcc.has(t.name)) firstOcc.set(t.name, t);
    }

    let varbCount = 0;
    const reportedUndef = new Set();
    for (const t of tokenize(san, block.start, block.end)) {
        if (skipTok(san, t.index) || skipName(t.name)) continue;
        if (bindings.has(t.name)) continue;
        if (reportedUndef.has(t.name)) continue;
        reportedUndef.add(t.name);
        emitDiag(diags, starts, t.index, t.end,
            "未定义的变量：" + t.name + "（当前函数内未找到参数、赋值或模式绑定）", "warning");
        varbCount++;
        if (varbCount >= MAX_VARIABLE_DIAGS) break;
    }

    for (const b of bindings.values()) {
        if (b.kind === "pattern") continue;
        if (skipName(b.name)) continue;
        if ((occ.get(b.name) || 0) <= 1) {
            emitDiag(diags, starts, b.index, b.end,
                "变量 '" + b.name + "' 已绑定但未使用", "warning");
            varbCount++;
            if (varbCount >= MAX_VARIABLE_DIAGS) break;
        }
    }
}

function analyzeDocument(text, options) {
    const opts = options || {};
    const diags = [];
    if (typeof text !== "string") return diags;
    if (text.length === 0) return diags;
    const isHrl = !!isHrlPath(opts.fsPath);
    const san = sanitize(text);
    const starts = buildLineStarts(text);
    checkBrackets(san, starts, diags);
    checkKeyWords(san, starts, diags);
    if (!isHrl && text.length <= MAX_ANALYSIS_CHARS) {
        const blocks = findFunctionBlocks(text, san);
        for (const b of blocks) {
            parseFuctionBlockVariables(text, san, starts, b, diags);
        }
    }
    return diags;
}

function isHrlPath(p) {
    return typeof p === "string" && /\.hrl$/i.test(p);
}

function findDocumentSymbols(text) {
    const res = [];
    const starts = buildLineStarts(text);
    let m;
    const funcRe = /^([a-z][A-Za-z0-9_@']*)\s*\(/gm;
    while ((m = funcRe.exec(text)) !== null) {
        const name = m[1];
        const p = offsetToPos(starts, m.index);
        res.push({ name, kind: "function", line: p.line, col: p.col });
    }
    const dirRe = /^\s*-(record|define|type|module)\s*\(\s*([A-Za-z0-9_@']+)/gm;
    while ((m = dirRe.exec(text)) !== null) {
        const name = m[2];
        const p = offsetToPos(starts, m.index + m[0].indexOf(name));
        const kind = m[1] === "record" ? "record"
            : m[1] === "define" ? "macro"
            : m[1] === "module" ? "module" : "type";
        res.push({ name, kind, line: p.line, col: p.col });
    }
    const modRe = /^\s*(-module)\s*\(\s*([a-z][A-Za-z0-9_@']*)\s*\)/gm;
    let mm;
    while ((mm = modRe.exec(text)) !== null) {
        if (res.some(r => r.name === mm[2] && r.kind === "module")) continue;
        const p = offsetToPos(starts, mm.index + mm[0].indexOf(mm[2]));
        res.push({ name: mm[2], kind: "module", line: p.line, col: p.col });
    }
    return res;
}

function findLocalDefinition(text, symbol, lineNumber) {
    if (!symbol) return [];
    const san = sanitize(text);
    const starts = buildLineStarts(text);
    const out = [];
    const sym = symbol.replace(/^[\?#]+/, "");

    // local functions / records / definess / moduls
    const syms = findDocumentSymbols(text);
    for (const s of syms) {
        if (s.name === sym) out.push({ line: s.line, col: s.col, kind: s.kind });
    }
    if (out.length > 0) return out;

    // local variable inside the enclosing function block
    if (/^[A-Z_]/.test(sym) && !sym.startsWith("_")) {
        const pos = Math.min(text.length, (lineNumber >= 0 ? starts[Math.min(lineNumber, starts.length - 1)] : 0));
        const blocks = findFunctionBlocks(text, san);
        let current = null;
        for (const b of blocks) {
            if (b.start <= pos && pos <= b.end) { current = b; break; }
            if (b.start > pos) break;
        }
        if (!current) return [];
        const bs = san.slice(current.start, current.end);
        const bindings = new Map();
        const firstLineEnd = bs.indexOf("\n") >= 0 ? bs.indexOf("\n") : bs.length;
        const openLocal = bs.slice(0, firstLineEnd).indexOf("(");
        if (openLocal >= 0) {
            const openAbs = current.start + openLocal;
            const closeAbs = findMatchingClose(san, openAbs, "(", ")", current.end);
            if (closeAbs > openAbs) {
                for (const t of tokenize(san, openAbs + 1, closeAbs)) {
                    if (skipTok(san, t.index) || skipName(t.name)) continue;
                    addBinding(bindings, t.name, t.index, t.end, "param");
                }
            }
        }
        const bs2 = san.slice(current.start, current.end);
        const asgnRe = /([A-Z_][A-Za-z0-9_@']*)[ \t]*=(?![=:<>/])/g;
        let m;
        while ((m = asgnRe.exec(bs2)) !== null) {
            const idx = current.start + m.index;
            const name = m[1];
            if (skipTok(san, idx) || skipName(name)) continue;
            addBinding(bindings, name, idx, idx + name.length, "assignment");
        }
        const patRe = /[}\]]\s*=(?![=:<>/])/g;
        while ((m = patRe.exec(bs2)) !== null) {
            const closeAbs = current.start + m.index;
            const ch = san[closeAbs];
            const openCh = ch === "}" ? "{" : "[";
            const openAbs = findMatchingOpen(san, closeAbs, openCh, ch, current.start);
            if (openAbs >= 0) addPatternBindings(bindings, san, openAbs + 1, closeAbs, current.start, "pattern");
        }
        const bnd = bindings.get(sym);
        if (bnd) {
            const p = offsetToPos(starts, bnd.index);
            out.push({ line: p.line, col: p.col, kind: "variable" });
        }
    }
    return out;
}

module.exports = { sanitize, analyzeDocument, findDocumentSymbols, findLocalDefinition };
