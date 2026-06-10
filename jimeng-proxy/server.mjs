/**
 * 本地代理：浏览器 → 本服务 → 火山「即梦图片 4.6」视觉 OpenAPI（异步提交 + 轮询结果）
 *
 * 文档要点（与你粘贴的一致）：
 *   POST https://visual.volcengineapi.com?Action=CVSync2AsyncSubmitTask&Version=2022-08-31
 *   POST https://visual.volcengineapi.com?Action=CVSync2AsyncGetResult&Version=2022-08-31
 *   Header 签名：Region=cn-north-1，Service=cv（见火山「公共参数 - 签名」）
 *   Body：req_key 固定为 jimeng_seedream46_cvtob
 *
 * 环境变量（二选一命名，优先左侧）：
 *   VOLC_ACCESSKEY 或 JIMENG_ACCESS_KEY_ID
 *   VOLC_SECRETKEY 或 JIMENG_SECRET_ACCESS_KEY
 *
 * 可选：JIMENG_REQ_KEY（默认 jimeng_seedream46_cvtob）、PORT（默认 3456）
 *
 * 依赖：在 jimeng-proxy 目录执行 npm install
 *
 * 启动：npm start
 */
import http from 'http';
import { Signer } from '@volcengine/openapi';

const PORT = Number(process.env.PORT || 3456);
const VISUAL_HOST = 'https://visual.volcengineapi.com';
const SUBMIT_ACTION = 'CVSync2AsyncSubmitTask';
const RESULT_ACTION = 'CVSync2AsyncGetResult';
const API_VERSION = '2022-08-31';
const DEFAULT_REQ_KEY = process.env.JIMENG_REQ_KEY || 'jimeng_seedream46_cvtob';

const AK = process.env.VOLC_ACCESSKEY || process.env.JIMENG_ACCESS_KEY_ID || '';
const SK = process.env.VOLC_SECRETKEY || process.env.JIMENG_SECRET_ACCESS_KEY || '';

function pathnameOnly(reqUrl) {
  try {
    return new URL(reqUrl, 'http://127.0.0.1').pathname;
  } catch {
    const i = reqUrl.indexOf('?');
    return i === -1 ? reqUrl : reqUrl.slice(0, i);
  }
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function buildUrl(action) {
  const u = new URL(VISUAL_HOST);
  u.searchParams.set('Action', action);
  u.searchParams.set('Version', API_VERSION);
  return u.toString();
}

async function signedVisualPost(action, bodyObj) {
  const bodyStr = JSON.stringify(bodyObj);
  const requestData = {
    region: 'cn-north-1',
    method: 'POST',
    params: {
      Action: action,
      Version: API_VERSION
    },
    headers: {
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: bodyStr
  };
  const signer = new Signer(requestData, 'cv');
  signer.addAuthorization({ accessKeyId: AK, secretKey: SK });

  const url = buildUrl(action);
  const res = await fetch(url, {
    method: 'POST',
    headers: requestData.headers,
    body: bodyStr
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { _parseError: true, raw: text.slice(0, 2000) };
  }
  return { httpOk: res.ok, status: res.status, json };
}

function firstImageFromGetResult(json) {
  if (!json || typeof json !== 'object') return null;
  const data = json.data;
  if (!data || typeof data !== 'object') return null;
  const urls = data.image_urls;
  if (Array.isArray(urls) && urls.length && typeof urls[0] === 'string') return urls[0];
  const b64s = data.binary_data_base64;
  if (Array.isArray(b64s) && b64s.length && typeof b64s[0] === 'string') {
    return `data:image/png;base64,${b64s[0]}`;
  }
  return null;
}

/** 火山常返回短时有效的 https 结果图；前端 canvas 压图会受跨域限制，且把 URL 存 localStorage 后链接过期会裂图。此处由代理拉取并内联为 data URL（仅允许常见火山/字节系域名）。 */
const MAX_INLINE_BYTES = Number(process.env.JIMENG_MAX_INLINE_BYTES || 12 * 1024 * 1024);

function isAllowedJimengImageHost(hostname) {
  const h = String(hostname || '')
    .toLowerCase()
    .trim();
  if (!h) return false;
  const extra = (process.env.JIMENG_IMAGE_HOST_ALLOWLIST || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  for (const suf of extra) {
    if (h === suf || h.endsWith(`.${suf}`)) return true;
  }
  return (
    h.endsWith('.volces.com') ||
    h.endsWith('.volcengine.com') ||
    h.endsWith('.byteimg.com') ||
    h.endsWith('.pstatp.com') ||
    h.endsWith('.bytecdn.cn') ||
    h.endsWith('.ibyteimg.com')
  );
}

async function inlineRemoteJimengImageUrl(imageUrl) {
  if (!imageUrl || typeof imageUrl !== 'string') return imageUrl;
  const t = imageUrl.trim();
  if (/^data:/i.test(t)) return t;
  if (!/^https:\/\//i.test(t)) return imageUrl;
  try {
    const u = new URL(t);
    if (u.protocol !== 'https:') return imageUrl;
    if (!isAllowedJimengImageHost(u.hostname)) {
      console.warn('jimeng-proxy: skip inline, host not allowlisted:', u.hostname);
      return imageUrl;
    }
    const r = await fetch(t, { redirect: 'follow' });
    if (!r.ok) {
      console.warn('jimeng-proxy: fetch result image failed', r.status, t.slice(0, 120));
      return imageUrl;
    }
    const ab = await r.arrayBuffer();
    if (ab.byteLength > MAX_INLINE_BYTES) {
      console.warn('jimeng-proxy: result image too large to inline', ab.byteLength);
      return imageUrl;
    }
    const ct = (r.headers.get('content-type') || '').split(';')[0].trim();
    const mime = ct && ct.startsWith('image/') ? ct : 'image/png';
    return `data:${mime};base64,${Buffer.from(ab).toString('base64')}`;
  } catch (e) {
    console.warn('jimeng-proxy: inline result image error', e && e.message);
    return imageUrl;
  }
}

const server = http.createServer(async (req, res) => {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const path = pathnameOnly(req.url);

  if (path === '/api/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: true,
        service: 'jimeng-proxy',
        jimengApi: '即梦图片 4.6（火山 visual CVSync2Async*）',
        keysConfigured: Boolean(AK && SK),
        reqKey: DEFAULT_REQ_KEY,
        visualHost: VISUAL_HOST,
        port: PORT,
        generatePath: '/api/generate'
      })
    );
    return;
  }

  if (path !== '/api/generate' || req.method !== 'POST') {
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
    return;
  }

  if (!AK || !SK) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: false,
        error:
          '请设置 VOLC_ACCESSKEY 与 VOLC_SECRETKEY（或 JIMENG_ACCESS_KEY_ID / JIMENG_SECRET_ACCESS_KEY），勿写入前端页面'
      })
    );
    return;
  }

  let clientBody;
  try {
    clientBody = await readJsonBody(req);
  } catch (e) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: e.message || 'Bad request' }));
    return;
  }

  const prompt = (clientBody.prompt || '').trim();
  if (!prompt) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: '缺少 prompt' }));
    return;
  }

  const reqKey = (clientBody.req_key || DEFAULT_REQ_KEY).trim();

  const submitBody = {
    req_key: reqKey,
    prompt,
    force_single: clientBody.force_single !== false
  };
  if (Array.isArray(clientBody.image_urls) && clientBody.image_urls.length) {
    submitBody.image_urls = clientBody.image_urls.slice(0, 14);
  }
  if (clientBody.size != null) submitBody.size = clientBody.size;
  if (clientBody.width != null && clientBody.height != null) {
    submitBody.width = clientBody.width;
    submitBody.height = clientBody.height;
  }
  if (clientBody.scale != null) submitBody.scale = clientBody.scale;
  if (clientBody.min_ratio != null) submitBody.min_ratio = clientBody.min_ratio;
  if (clientBody.max_ratio != null) submitBody.max_ratio = clientBody.max_ratio;

  try {
    const sub = await signedVisualPost(SUBMIT_ACTION, submitBody);
    const sj = sub.json;
    if (sj.code !== 10000 || !sj.data || !sj.data.task_id) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          error: sj.message || `提交失败 code=${sj.code}`,
          upstream: sj
        })
      );
      return;
    }

    const taskId = sj.data.task_id;
    const pollBody = {
      req_key: reqKey,
      task_id: taskId,
      req_json: JSON.stringify({ return_url: true })
    };

    const maxAttempts = Number(process.env.JIMENG_POLL_MAX || 90);
    const intervalMs = Number(process.env.JIMENG_POLL_INTERVAL_MS || 2000);

    for (let i = 0; i < maxAttempts; i++) {
      await sleep(intervalMs);
      const got = await signedVisualPost(RESULT_ACTION, pollBody);
      const gj = got.json;

      if (gj.code !== 10000) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: false,
            error: gj.message || `查询失败 code=${gj.code}`,
            upstream: gj
          })
        );
        return;
      }

      const st = gj.data && gj.data.status;
      if (st === 'in_queue' || st === 'generating') continue;

      if (st === 'not_found' || st === 'expired') {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            ok: false,
            error: `任务状态：${st}`,
            upstream: gj
          })
        );
        return;
      }

      if (st === 'done') {
        let imageUrl = firstImageFromGetResult(gj);
        if (!imageUrl) {
          res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: false,
              error: '任务已完成但未返回图片 URL / base64',
              upstream: gj
            })
          );
          return;
        }
        imageUrl = await inlineRemoteJimengImageUrl(imageUrl);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, imageUrl, taskId }));
        return;
      }

      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(
        JSON.stringify({
          ok: false,
          error: `未知任务状态: ${String(st)}`,
          upstream: gj
        })
      );
      return;
    }

    res.writeHead(504, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        ok: false,
        error: `轮询超时（${maxAttempts} 次 × ${intervalMs}ms），请稍后重试或调大 JIMENG_POLL_MAX`,
        taskId
      })
    );
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: String(err.message || err) }));
  }
});

const HOST = process.env.HOST || '0.0.0.0';

server.listen(PORT, HOST, () => {
  console.log(`Jimeng 4.6 代理 http://${HOST}:${PORT}`);
  console.log(`  POST /api/generate  → 火山 ${VISUAL_HOST}（req_key=${DEFAULT_REQ_KEY}）`);
  console.log(`  GET  /api/health     → 检测密钥是否已配置（不写密钥到前端）`);
  console.log('环境变量: VOLC_ACCESSKEY + VOLC_SECRETKEY（或 JIMENG_ACCESS_KEY_ID / JIMENG_SECRET_ACCESS_KEY）');
});
