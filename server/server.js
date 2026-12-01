// server.js —— HTTP 服务：静态托管 web/ 前端 + REST API
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('./db');

const PORT = process.env.PORT || 3000;
const WEB_DIR = path.join(__dirname, '..', 'web');

db.ensureSeeded();

// ---------- 会话 ----------
const sessions = new Map(); // token -> user
function newToken(){ return crypto.randomBytes(24).toString('hex'); }

const ROLE_LABEL = { super:'超级管理员', admin:'管理员', reader:'读者' };

// ---------- 工具 ----------
function sendJson(res, status, obj){
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req){
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', c => { raw += c; if(raw.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch(e){ resolve({}); }
    });
  });
}
function getUser(req){
  const h = req.headers['authorization'] || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  if(!m) return null;
  return sessions.get(m[1]) || null;
}
function requireRole(user, roles){
  return user && roles.includes(user.role);
}

// ---------- 静态文件 ----------
const MIME = {
  '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8', '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg',
  '.gif':'image/gif', '.svg':'image/svg+xml', '.ico':'image/x-icon', '.woff':'font/woff', '.woff2':'font/woff2'
};
function serveStatic(req, res, pathname){
  let p = pathname === '/' ? 'index.html' : pathname;
  try { p = decodeURIComponent(p); } catch(e){ p = pathname; }
  const fp = path.join(WEB_DIR, p);
  const rel = path.relative(WEB_DIR, fp);
  if(rel.startsWith('..') || path.isAbsolute(rel)){
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(fp, (err, data) => {
    if(err){
      res.writeHead(404, { 'Content-Type':'text/html; charset=utf-8' });
      res.end('<h1>404</h1>'); return;
    }
    const ext = path.extname(fp).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

// ---------- 路由 ----------
async function handleApi(req, res, url, method, body){
  const p = url.pathname;
  const user = getUser(req);

  // 登录 / 会话
  if(p === '/api/login' && method === 'POST'){
    const r = db.login(body.username, body.password);
    if(r.error) return sendJson(res, 401, r);
    const token = newToken();
    sessions.set(token, r.user);
    return sendJson(res, 200, { token, user: r.user });
  }
  if(p === '/api/me' && method === 'GET'){
    if(!user) return sendJson(res, 401, { error:'未登录' });
    return sendJson(res, 200, { user });
  }
  if(p === '/api/logout' && method === 'POST'){
    const h = req.headers['authorization'] || '';
    const m = h.match(/^Bearer\s+(.+)$/i);
    if(m) sessions.delete(m[1]);
    return sendJson(res, 200, { ok:true });
  }

  // 图书
  if(p === '/api/books' && method === 'GET'){
    return sendJson(res, 200, db.listBooks());
  }
  if(p === '/api/books' && method === 'POST'){
    if(!requireRole(user, ['admin','super'])) return sendJson(res, 403, { error:'无权限' });
    return sendJson(res, 200, db.createBook(body));
  }

  // 读者
  if(p === '/api/readers' && method === 'GET'){
    if(!requireRole(user, ['admin','super'])) return sendJson(res, 403, { error:'无权限' });
    return sendJson(res, 200, db.listReaders());
  }
  if(p === '/api/readers' && method === 'POST'){
    if(!requireRole(user, ['admin','super'])) return sendJson(res, 403, { error:'无权限' });
    const r = db.createReader(body);
    return sendJson(res, r.error ? 400 : 200, r);
  }

  // 借阅
  if(p === '/api/borrows' && method === 'GET'){
    if(!user) return sendJson(res, 401, { error:'未登录' });
    let readerId = url.searchParams.get('readerId');
    if(user.role === 'reader') readerId = String(user.readerId); // 读者只能看自己
    const q = new URLSearchParams();
    if(readerId) q.set('readerId', readerId);
    if(url.searchParams.get('status')) q.set('status', url.searchParams.get('status'));
    return sendJson(res, 200, db.listBorrows(q));
  }
  if(p === '/api/borrows' && method === 'POST'){
    if(!user) return sendJson(res, 401, { error:'未登录' });
    let readerId = Number(body.readerId);
    if(user.role === 'reader') readerId = user.readerId;
    if(!readerId) return sendJson(res, 400, { error:'缺少读者' });
    const r = db.borrow(readerId, Number(body.bookId));
    return sendJson(res, r.error ? 400 : 200, r);
  }

  // 预约
  if(p === '/api/reservations' && method === 'GET'){
    if(!user || !user.readerId) return sendJson(res, 401, { error:'未登录' });
    return sendJson(res, 200, db.listReservations(user.readerId));
  }
  if(p === '/api/reservations' && method === 'POST'){
    if(!user || !user.readerId) return sendJson(res, 401, { error:'未登录' });
    const r = db.reserve(user.readerId, Number(body.bookId));
    return sendJson(res, r.error ? 400 : 200, r);
  }

  // 通知
  if(p === '/api/notifications' && method === 'GET'){
    if(!user || !user.readerId) return sendJson(res, 401, { error:'未登录' });
    return sendJson(res, 200, db.listNotifications(user.readerId));
  }

  // 统计 / 账号
  if(p === '/api/stats' && method === 'GET'){
    if(!requireRole(user, ['admin','super'])) return sendJson(res, 403, { error:'无权限' });
    return sendJson(res, 200, db.stats());
  }
  if(p === '/api/users' && method === 'GET'){
    if(!requireRole(user, ['super'])) return sendJson(res, 403, { error:'无权限' });
    return sendJson(res, 200, db.listUsers());
  }

  // 重置（演示用）
  if(p === '/api/reset' && method === 'POST'){
    if(!requireRole(user, ['admin','super'])) return sendJson(res, 403, { error:'无权限' });
    db.reset();
    sessions.clear();
    return sendJson(res, 200, { ok:true });
  }

  // 带 :id 的路径
  let m;
  if((m = p.match(/^\/api\/books\/(\d+)\/toggle$/)) && method === 'POST'){
    if(!requireRole(user, ['admin','super'])) return sendJson(res, 403, { error:'无权限' });
    const r = db.toggleBook(Number(m[1]));
    return sendJson(res, r.error ? 400 : 200, r);
  }
  if((m = p.match(/^\/api\/books\/(\d+)$/)) && method === 'PUT'){
    if(!requireRole(user, ['admin','super'])) return sendJson(res, 403, { error:'无权限' });
    const r = db.updateBook(Number(m[1]), body);
    return sendJson(res, r.error ? 400 : 200, r);
  }
  if((m = p.match(/^\/api\/borrows\/(\d+)\/return$/)) && method === 'POST'){
    if(!user) return sendJson(res, 401, { error:'未登录' });
    const r = db.returnBook(Number(m[1]));
    return sendJson(res, r.error ? 400 : 200, r);
  }
  if((m = p.match(/^\/api\/borrows\/(\d+)\/renew$/)) && method === 'POST'){
    if(!user) return sendJson(res, 401, { error:'未登录' });
    const r = db.renew(Number(m[1]));
    return sendJson(res, r.error ? 400 : 200, r);
  }
  if((m = p.match(/^\/api\/reservations\/(\d+)\/cancel$/)) && method === 'POST'){
    if(!user) return sendJson(res, 401, { error:'未登录' });
    const r = db.cancelReserve(Number(m[1]));
    return sendJson(res, r.error ? 400 : 200, r);
  }
  if((m = p.match(/^\/api\/notifications\/(\d+)\/read$/)) && method === 'POST'){
    if(!user) return sendJson(res, 401, { error:'未登录' });
    const r = db.markRead(Number(m[1]));
    return sendJson(res, r.error ? 400 : 200, r);
  }
  if((m = p.match(/^\/api\/users\/(\d+)\/role$/)) && method === 'POST'){
    if(!requireRole(user, ['super'])) return sendJson(res, 403, { error:'无权限' });
    const r = db.changeRole(Number(m[1]), body.role);
    return sendJson(res, r.error ? 400 : 200, r);
  }

  return sendJson(res, 404, { error:'接口不存在' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if(url.pathname.startsWith('/api/')){
      const body = await readBody(req);
      await handleApi(req, res, url, req.method, body);
    } else {
      serveStatic(req, res, url.pathname);
    }
  } catch(e){
    console.error(e);
    if(!res.headersSent) sendJson(res, 500, { error:'服务器内部错误' });
  }
});

server.listen(PORT, () => {
  console.log('图书管理系统后端已启动');
  console.log('  前端页面: http://localhost:' + PORT);
  console.log('  API 基址: http://localhost:' + PORT + '/api');
  console.log('  演示账号: admin/admin123 (超管) | lib/lib123 (管理员) | zhang/123456 (读者)');
});