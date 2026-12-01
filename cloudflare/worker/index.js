// index.js —— Cloudflare Worker 入口：静态资源由平台托管，这里处理 /api/* 路由。
import * as db from './db.js';

const SECRET_FALLBACK = 'library-system-dev-secret-change-me';
const enc = new TextEncoder();

function json(data, status = 200){
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}
async function readJson(request){
  try { return await request.json(); } catch(e){ return {}; }
}

// ---------- 会话（HMAC 签名、无状态） ----------
async function hmacSign(secret, msg){
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name:'HMAC', hash:'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  return btoa(String.fromCharCode(...new Uint8Array(sig)));
}
function b64encode(s){ return btoa(unescape(encodeURIComponent(s))); }
function b64decode(s){ return decodeURIComponent(escape(atob(s))); }
async function signToken(secret, uid){
  const payload = b64encode(JSON.stringify({ uid, exp: Date.now() + 7 * 86400000 }));
  const sig = await hmacSign(secret, payload);
  return payload + '.' + sig;
}
async function verifyToken(secret, token){
  if(typeof token !== 'string') return null;
  const i = token.lastIndexOf('.');
  if(i < 0) return null;
  const payload = token.slice(0, i), sig = token.slice(i + 1);
  if(await hmacSign(secret, payload) !== sig) return null;
  let d;
  try { d = JSON.parse(b64decode(payload)); } catch(e){ return null; }
  if(!d || !d.uid || Date.now() > d.exp) return null;
  return d;
}

const ADMIN = ['admin','super'];
function isAdmin(user){ return user && ADMIN.includes(user.role); }
function isSuper(user){ return user && user.role === 'super'; }
function toClientUser(u){ return u ? { id:u.id, username:u.username, name:u.name, role:u.role, readerId:u.reader_id, phone: (u.phone || '') } : null; }

async function currentUser(env, request){
  const auth = request.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if(!m) return null;
  const d = await verifyToken(env.TOKEN_SECRET || SECRET_FALLBACK, m[1]);
  if(!d) return null;
  return await db.getUserById(env.DB, d.uid);
}

async function handleApi(request, env, url){
  const method = request.method;
  const p = url.pathname;
  const DB = env.DB;
  const user = await currentUser(env, request);
  const body = (method === 'POST' || method === 'PUT') ? await readJson(request) : {};

  // 登录 / 会话
  if(p === '/api/login' && method === 'POST'){
    const r = await db.login(DB, body.username, body.password);
    if(r.error) return json(r, 401);
    const token = await signToken(env.TOKEN_SECRET || SECRET_FALLBACK, r.user.id);
    return json({ token, user: r.user });
  }
  if(p === '/api/me' && method === 'GET'){
    if(!user) return json({ error:'未登录' }, 401);
    return json({ user: toClientUser(user) });
  }
  if(p === '/api/me/password' && method === 'POST'){
    if(!user) return json({ error:'未登录' }, 401);
    const r = await db.changePassword(DB, user.id, body.oldPassword, body.newPassword);
    return json(r, r.error ? 400 : 200);
  }
  if(p === '/api/me/profile' && method === 'POST'){
    if(!user) return json({ error:'未登录' }, 401);
    const r = await db.updateProfile(DB, user.id, body.name, body.phone);
    return json(r, r.error ? 400 : 200);
  }
  if(p === '/api/logout' && method === 'POST'){
    return json({ ok:true });
  }

  // 图书
  if(p === '/api/books' && method === 'GET') return json(await db.listBooks(DB));
  if(p === '/api/books' && method === 'POST'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    return json(await db.createBook(DB, body));
  }
  if(p === '/api/books/import' && method === 'POST'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    return json(await db.importBooks(DB, typeof body.data === 'string' ? body.data : ''));
  }

  // 读者
  if(p === '/api/readers' && method === 'GET'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    return json(await db.listReaders(DB));
  }
  if(p === '/api/readers' && method === 'POST'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    const r = await db.createReader(DB, body);
    return json(r, r.error ? 400 : 200);
  }
  // 为已有读者创建登录账号
  let mr;
  if((mr = p.match(/^\/api\/readers\/(\d+)\/create-account$/)) && method === 'POST'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    const r = await db.createAccountForReader(DB, Number(mr[1]), body);
    return json(r, r.error ? 400 : 200);
  }

  // 借阅
  if(p === '/api/borrows' && method === 'GET'){
    if(!user) return json({ error:'未登录' }, 401);
    let readerId = url.searchParams.get('readerId');
    if(user.role === 'reader') readerId = String(user.reader_id);
    return json(await db.listBorrows(DB, { readerId: readerId || undefined, status: url.searchParams.get('status') || undefined }));
  }
  if(p === '/api/borrows/history' && method === 'GET'){
    if(!user) return json({ error:'未登录' }, 401);
    const q = {
      kw: url.searchParams.get('kw') || undefined,
      status: url.searchParams.get('status') || undefined,
      borrowDateFrom: url.searchParams.get('borrowDateFrom') || undefined,
      borrowDateTo: url.searchParams.get('borrowDateTo') || undefined,
      page: Number(url.searchParams.get('page')) || 1,
      pageSize: Number(url.searchParams.get('pageSize')) || 10,
    };
    if(user.role === 'reader') q.readerId = String(user.reader_id);
    else if(url.searchParams.get('readerId')) q.readerId = url.searchParams.get('readerId');
    return json(await db.listBorrowsPaged(DB, q));
  }
  if(p === '/api/borrows' && method === 'POST'){
    if(!user) return json({ error:'未登录' }, 401);
    let readerId = Number(body.readerId);
    if(user.role === 'reader') readerId = user.reader_id;
    if(!readerId) return json({ error:'缺少读者' }, 400);
    const r = await db.borrow(DB, readerId, Number(body.bookId));
    return json(r, r.error ? 400 : 200);
  }

  // 预约
  if(p === '/api/reservations' && method === 'GET'){
    if(!user || !user.reader_id) return json({ error:'未登录' }, 401);
    return json(await db.listReservations(DB, user.reader_id));
  }
  if(p === '/api/reservations' && method === 'POST'){
    if(!user || !user.reader_id) return json({ error:'未登录' }, 401);
    const r = await db.reserve(DB, user.reader_id, Number(body.bookId));
    return json(r, r.error ? 400 : 200);
  }

  // 通知
  if(p === '/api/notifications' && method === 'GET'){
    if(!user || !user.reader_id) return json({ error:'未登录' }, 401);
    return json(await db.listNotifications(DB, user.reader_id));
  }

  // 统计 / 账号
  if(p === '/api/stats' && method === 'GET'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    return json(await db.stats(DB));
  }
  if(p === '/api/users' && method === 'GET'){
    if(!isSuper(user)) return json({ error:'无权限' }, 403);
    return json(await db.listUsers(DB));
  }
  if(p === '/api/users' && method === 'POST'){
    if(!isSuper(user)) return json({ error:'无权限' }, 403);
    const r = await db.createUser(DB, body);
    return json(r, r.error ? 400 : 200);
  }

  // 重置（演示用）
  if(p === '/api/reset' && method === 'POST'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    await db.reset(DB);
    return json({ ok:true });
  }
  // 手动触发逾期催还提醒（管理员，便于演示/测试）
  if(p === '/api/remind-overdue' && method === 'POST'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    return json(await db.remindOverdue(DB));
  }

  // 带 :id 的路径
  let m;
  if((m = p.match(/^\/api\/users\/(\d+)\/reset-password$/)) && method === 'POST'){
    if(!isSuper(user)) return json({ error:'无权限' }, 403);
    const r = await db.resetUserPassword(DB, Number(m[1]), body.password);
    return json(r, r.error ? 400 : 200);
  }
  if((m = p.match(/^\/api\/books\/(\d+)\/toggle$/)) && method === 'POST'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    const r = await db.toggleBook(DB, Number(m[1]));
    return json(r, r.error ? 400 : 200);
  }
  if((m = p.match(/^\/api\/books\/(\d+)$/)) && method === 'PUT'){
    if(!isAdmin(user)) return json({ error:'无权限' }, 403);
    const r = await db.updateBook(DB, Number(m[1]), body);
    return json(r, r.error ? 400 : 200);
  }
  if((m = p.match(/^\/api\/borrows\/(\d+)\/return$/)) && method === 'POST'){
    if(!user) return json({ error:'未登录' }, 401);
    const r = await db.returnBook(DB, Number(m[1]));
    return json(r, r.error ? 400 : 200);
  }
  if((m = p.match(/^\/api\/borrows\/(\d+)\/renew$/)) && method === 'POST'){
    if(!user) return json({ error:'未登录' }, 401);
    const r = await db.renew(DB, Number(m[1]));
    return json(r, r.error ? 400 : 200);
  }
  if((m = p.match(/^\/api\/reservations\/(\d+)\/cancel$/)) && method === 'POST'){
    if(!user) return json({ error:'未登录' }, 401);
    const r = await db.cancelReserve(DB, Number(m[1]));
    return json(r, r.error ? 400 : 200);
  }
  if((m = p.match(/^\/api\/notifications\/(\d+)\/read$/)) && method === 'POST'){
    if(!user) return json({ error:'未登录' }, 401);
    const r = await db.markRead(DB, Number(m[1]));
    return json(r, r.error ? 400 : 200);
  }
  if((m = p.match(/^\/api\/users\/(\d+)\/role$/)) && method === 'POST'){
    if(!isSuper(user)) return json({ error:'无权限' }, 403);
    const r = await db.changeRole(DB, Number(m[1]), body.role);
    return json(r, r.error ? 400 : 200);
  }

  return json({ error:'接口不存在' }, 404);
}

let readyPromise;
function ensureReady(env){
  if(!readyPromise){
    readyPromise = (async () => {
      await db.ensureSchema(env.DB);
      await db.ensureSeeded(env.DB);
    })();
  }
  return readyPromise;
}

export default {
  async fetch(request, env){
    const url = new URL(request.url);
    const p = url.pathname;

    // 上传的封面图片（KV 公开访问）
    if(p.startsWith('/uploads/')){
      const key = p.slice('/uploads/'.length);
      if(key){
        const got = await env.COVERS.getWithMetadata(key, { type: 'arrayBuffer' });
        if(got && got.value) return new Response(got.value, {
          headers: {
            'Content-Type': (got.metadata && got.metadata.contentType) || 'image/jpeg',
            'Cache-Control': 'public, max-age=31536000'
          }
        });
      }
      return new Response('Not Found', { status: 404 });
    }

    // 封面图片上传（管理员，原始二进制 body）
    if(p === '/api/upload-cover' && request.method === 'POST'){
      try {
        await ensureReady(env);
        const user = await currentUser(env, request);
        if(!isAdmin(user)) return json({ error:'无权限' }, 403);
        const ab = await request.arrayBuffer();
        if(!ab || !ab.byteLength) return json({ error:'文件为空' }, 400);
        if(ab.byteLength > 5 * 1024 * 1024) return json({ error:'图片不能超过 5MB' }, 400);
        const ct = request.headers.get('Content-Type') || '';
        if(!/^image\//.test(ct)) return json({ error:'仅支持图片文件' }, 400);
        let ext = 'jpg';
        if(/png/.test(ct)) ext = 'png';
        else if(/webp/.test(ct)) ext = 'webp';
        else if(/gif/.test(ct)) ext = 'gif';
        else if(/svg/.test(ct)) ext = 'svg';
        const key = 'cover-' + Date.now() + '-' + Math.random().toString(36).slice(2,8) + '.' + ext;
        await env.COVERS.put(key, ab, { metadata: { contentType: ct } });
        return json({ ok:true, url: '/uploads/' + key });
      } catch(e){
        console.error(e);
        return json({ error:'上传失败' }, 500);
      }
    }

    if(p.startsWith('/api/')){
      try {
        await ensureReady(env);
        return await handleApi(request, env, url);
      } catch(e){
        console.error(e);
        return json({ error:'服务器内部错误' }, 500);
      }
    }
    // 非 /api 且未命中静态资源时返回 404
    return json({ error:'Not Found' }, 404);
  },
  async scheduled(event, env, ctx){
    try {
      await db.ensureSchema(env.DB);
      await db.ensureSeeded(env.DB);
      const r = await db.remindOverdue(env.DB);
      console.log('[cron] 逾期催还提醒已发送 ' + r.count + ' 条');
    } catch(e){
      console.error('[cron] 失败', e);
    }
  }
};