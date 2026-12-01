// db.js —— 数据层：SQLite 建表、种子数据与借还业务逻辑
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = path.join(__dirname, 'data.sqlite');
const db = new DatabaseSync(DB_PATH);

// 借阅规则常量
const LOAN_DAYS = 30;
const MAX_BOOKS = 5;
const FINE = 0.1;
const RENEW_DAYS = 30;

const DAY = 86400000;
function iso(d){ return d.toISOString().slice(0,10); }
function addDays(d, n){ const x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
function today(){ return iso(new Date()); }
function daysSince(dueIso){ return Math.round((new Date() - new Date(dueIso)) / DAY); }

// ---------- 密码（安全起见做加盐哈希，生产环境建议换 bcrypt） ----------
function hashPw(pw){
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pw, salt, 32).toString('hex');
  return salt + ':' + h;
}
function verifyPw(pw, stored){
  const [salt, h] = String(stored).split(':');
  if(!salt || !h) return false;
  return crypto.scryptSync(pw, salt, 32).toString('hex') === h;
}

// ---------- 建表 ----------
db.exec(`
  CREATE TABLE IF NOT EXISTS users(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    reader_id INTEGER
  );
  CREATE TABLE IF NOT EXISTS readers(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    card_no TEXT NOT NULL,
    phone TEXT
  );
  CREATE TABLE IF NOT EXISTS books(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    author TEXT, isbn TEXT, cat TEXT, publisher TEXT, year TEXT,
    location TEXT, call_no TEXT, intro TEXT,
    total INTEGER DEFAULT 1, available INTEGER DEFAULT 1,
    status TEXT DEFAULT 'normal', color TEXT
  );
  CREATE TABLE IF NOT EXISTS borrows(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL, reader_id INTEGER NOT NULL,
    borrow_date TEXT, due_date TEXT, renewed INTEGER DEFAULT 0,
    status TEXT DEFAULT 'borrowed', return_date TEXT, fine REAL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS reservations(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL, reader_id INTEGER NOT NULL,
    date TEXT, status TEXT DEFAULT 'waiting'
  );
  CREATE TABLE IF NOT EXISTS notifications(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reader_id INTEGER NOT NULL, msg TEXT, date TEXT, read INTEGER DEFAULT 0
  );
`);

// ---------- 种子数据 ----------
function reset(){
  db.exec('DELETE FROM borrows; DELETE FROM reservations; DELETE FROM notifications; DELETE FROM books; DELETE FROM readers; DELETE FROM users; DELETE FROM sqlite_sequence;');
  const now = new Date();
  const d = n => iso(addDays(now, n));

  const books = [
    { title:'三体', author:'刘慈欣', isbn:'9787536692930', cat:'文学', publisher:'重庆出版社', year:'2008', location:'A区-01架', call_no:'I247.5/40', intro:'地球文明与三体文明的信息交流与博弈。', total:5, available:4, status:'normal', color:'#4A7BA6' },
    { title:'活着', author:'余华', isbn:'9787506365437', cat:'文学', publisher:'作家出版社', year:'2012', location:'A区-01架', call_no:'I247.5/18', intro:'讲述一个人一生的苦难与承受。', total:3, available:2, status:'normal', color:'#C4704F' },
    { title:'深入理解计算机系统', author:'Randal E. Bryant', isbn:'9787111544937', cat:'计算机', publisher:'机械工业出版社', year:'2016', location:'B区-03架', call_no:'TP3/102', intro:'计算机系统原理经典教材。', total:2, available:2, status:'normal', color:'#3E8E7E' },
    { title:'算法导论', author:'Thomas H. Cormen', isbn:'9787111407010', cat:'计算机', publisher:'机械工业出版社', year:'2013', location:'B区-03架', call_no:'TP301/22', intro:'算法的权威参考书。', total:4, available:3, status:'normal', color:'#5A5FC9' },
    { title:'万历十五年', author:'黄仁宇', isbn:'9787101054413', cat:'历史', publisher:'中华书局', year:'2007', location:'C区-06架', call_no:'K248/12', intro:'以万历十五年切入明代历史。', total:3, available:3, status:'normal', color:'#9A6A4F' },
    { title:'时间简史', author:'史蒂芬·霍金', isbn:'9787535732309', cat:'科学', publisher:'湖南科学技术出版社', year:'2010', location:'D区-08架', call_no:'P159/7', intro:'宇宙起源与时间的科普经典。', total:2, available:2, status:'normal', color:'#4F7C6B' },
    { title:'经济学原理', author:'N. Gregory Mankiw', isbn:'9787301312964', cat:'经济', publisher:'北京大学出版社', year:'2015', location:'E区-02架', call_no:'F0/56', intro:'经济学入门教材。', total:4, available:4, status:'normal', color:'#B8863E' },
    { title:'红楼梦', author:'曹雪芹', isbn:'9787020002207', cat:'文学', publisher:'人民文学出版社', year:'1996', location:'A区-02架', call_no:'I242.4/5', intro:'中国古典四大名著之一。', total:6, available:6, status:'normal', color:'#B04A5A' },
    { title:'百年孤独', author:'加西亚·马尔克斯', isbn:'9787544296463', cat:'文学', publisher:'南海出版公司', year:'2011', location:'A区-02架', call_no:'I775.4/3', intro:'布恩迪亚家族七代人的传奇。', total:2, available:0, status:'normal', color:'#6B5AAA' },
    { title:'艺术的故事', author:'贡布里希', isbn:'9787104040623', cat:'艺术', publisher:'广西美术出版社', year:'2008', location:'F区-01架', call_no:'J110.9/1', intro:'最负盛名的艺术史入门。', total:1, available:1, status:'normal', color:'#4F8A6B' }
  ];
  const insBook = db.prepare('INSERT INTO books(title,author,isbn,cat,publisher,year,location,call_no,intro,total,available,status,color) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
  books.forEach(b => insBook.run(b.title,b.author,b.isbn,b.cat,b.publisher,b.year,b.location,b.call_no,b.intro,b.total,b.available,b.status,b.color));

  const insReader = db.prepare('INSERT INTO readers(name,card_no,phone) VALUES(?,?,?)');
  insReader.run('张三','R2024001','13800000001');
  insReader.run('李四','R2024002','13800000002');
  insReader.run('王五','R2024003','13800000003');
  const r1 = 1, r2 = 2, r3 = 3;

  const insUser = db.prepare('INSERT INTO users(username,password,name,role,reader_id) VALUES(?,?,?,?,?)');
  insUser.run('admin', hashPw('admin123'), '系统管理员', 'super', null);
  insUser.run('lib', hashPw('lib123'), '王馆员', 'admin', null);
  insUser.run('zhang', hashPw('123456'), '张三', 'reader', r1);
  insUser.run('li', hashPw('123456'), '李四', 'reader', r2);
  insUser.run('wang', hashPw('123456'), '王五', 'reader', r3);

  const b1 = 1, b2 = 2, b4 = 4, b6 = 6, b9 = 9;
  const insBorrow = db.prepare('INSERT INTO borrows(book_id,reader_id,borrow_date,due_date,renewed,status,return_date,fine) VALUES(?,?,?,?,?,?,?,?)');
  insBorrow.run(b1, r1, d(-20), d(10), 0, 'borrowed', null, 0);
  insBorrow.run(b2, r1, d(-40), d(-10), 0, 'borrowed', null, 0);   // 已逾期
  insBorrow.run(b9, r1, d(-8), d(22), 0, 'borrowed', null, 0);
  insBorrow.run(b4, r2, d(-5), d(25), 0, 'borrowed', null, 0);
  insBorrow.run(b9, r3, d(-8), d(22), 0, 'borrowed', null, 0);
  insBorrow.run(b6, r2, d(-50), d(-20), 0, 'returned', d(-18), 0.2);

  db.prepare('INSERT INTO reservations(book_id,reader_id,date,status) VALUES(?,?,?,?)').run(b9, r2, d(-3), 'waiting');
  db.prepare('INSERT INTO notifications(reader_id,msg,date,read) VALUES(?,?,?,?)').run(r1, '您借阅的《活着》已逾期 10 天，请尽快归还并按 0.1 元/天 缴纳滞纳金。', d(-1), 0);
  db.prepare('INSERT INTO notifications(reader_id,msg,date,read) VALUES(?,?,?,?)').run(r1, '您借阅的《三体》将于 ' + d(10) + ' 到期，请按时归还。', d(-2), 0);
}

// 首次启动且无数据时自动 seed
function ensureSeeded(){
  const row = db.prepare('SELECT COUNT(*) AS c FROM books').get();
  if(!row || row.c === 0) reset();
}

// ---------- 查询辅助 ----------
const row = (sql, ...p) => db.prepare(sql).get(...p);
const rows = (sql, ...p) => db.prepare(sql).all(...p);

function isOverdueBorrow(b){ return b.status === 'borrowed' && today() > b.due_date; }
function borrowFine(b){
  if(b.status === 'returned') return b.fine || 0;
  if(isOverdueBorrow(b)) return +(Math.max(0, daysSince(b.due_date)) * FINE).toFixed(2);
  return 0;
}

function readerActive(readerId){ return rows('SELECT * FROM borrows WHERE reader_id=? AND status=\'borrowed\'', readerId); }

// ---------- 对外 API（返回纯 JS 对象，编号统一为数字） ----------
function login(username, password){
  const u = row('SELECT * FROM users WHERE username=?', username);
  if(!u || !verifyPw(password, u.password)) return { error:'账号或密码错误' };
  return { user: { id:u.id, username:u.username, name:u.name, role:u.role, readerId:u.reader_id } };
}

function listBooks(){
  return { books: rows('SELECT * FROM books ORDER BY id') };
}

function bookById(id){ return row('SELECT * FROM books WHERE id=?', id); }

function createBook(d){
  const title = (d.title||'').trim();
  if(!title) return { error:'请填写书名' };
  const total = Math.max(1, parseInt(d.total,10) || 1);
  const colors = ['#4A7BA6','#C4704F','#3E8E7E','#5A5FC9','#9A6A4F','#4F7C6B','#B8863E','#B04A5A','#6B5AAA','#4F8A6B'];
  const r = db.prepare('INSERT INTO books(title,author,isbn,cat,publisher,year,location,call_no,intro,total,available,status,color) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(title, d.author||'', d.isbn||'', d.cat||'未分类', d.publisher||'', d.year||'', d.location||'', d.callNo||'', d.intro||'', total, total, 'normal', colors[Math.floor(Math.random()*colors.length)]);
  return { ok:true, book: bookById(Number(r.lastInsertRowid)) };
}

function updateBook(id, d){
  const b = bookById(id);
  if(!b) return { error:'图书不存在' };
  const total = Math.max(1, parseInt(d.total,10) || b.total);
  const diff = total - b.total;
  const available = Math.max(0, Math.min(total, b.available + diff));
  db.prepare('UPDATE books SET title=?,author=?,isbn=?,cat=?,publisher=?,year=?,location=?,call_no=?,intro=?,total=?,available=? WHERE id=?')
    .run((d.title||'').trim() || b.title, d.author ?? b.author, d.isbn ?? b.isbn, d.cat ?? b.cat, d.publisher ?? b.publisher, d.year ?? b.year, d.location ?? b.location, d.callNo ?? b.call_no, d.intro ?? b.intro, total, available, id);
  return { ok:true, book: bookById(id) };
}

function toggleBook(id){
  const b = bookById(id);
  if(!b) return { error:'图书不存在' };
  const next = b.status === '下架' ? 'normal' : '下架';
  db.prepare('UPDATE books SET status=? WHERE id=?').run(next, id);
  return { ok:true, book: bookById(id) };
}

function listReaders(){
  const readers = rows('SELECT * FROM readers ORDER BY id');
  const out = readers.map(r => {
    const active = readerActive(r.id);
    const overdue = active.filter(isOverdueBorrow).length;
    const fine = active.reduce((s,b)=>s+borrowFine(b),0);
    return { ...r, inBorrow: active.length, overdue, fine: +fine.toFixed(2) };
  });
  return { readers: out };
}

function createReader(d){
  const name = (d.name||'').trim();
  if(!name) return { error:'请填写姓名' };
  const cardNo = 'R' + String(Date.now()).slice(-6);
  db.prepare('INSERT INTO readers(name,card_no,phone) VALUES(?,?,?)').run(name, cardNo, d.phone||'');
  return { ok:true, reader: row('SELECT * FROM readers WHERE name=?', name) };
}

function listBorrows(q){
  const readerId = q.get('readerId');
  const status = q.get('status'); // 'borrowed' | 'returned' | 省略=全部
  let sql = 'SELECT br.*, bk.title AS book_title, bk.color AS book_color, rd.name AS reader_name FROM borrows br JOIN books bk ON bk.id=br.book_id JOIN readers rd ON rd.id=br.reader_id';
  const cond = []; const p = [];
  if(readerId){ cond.push('br.reader_id=?'); p.push(Number(readerId)); }
  if(status){ cond.push('br.status=?'); p.push(status); }
  if(cond.length) sql += ' WHERE ' + cond.join(' AND ');
  sql += ' ORDER BY br.id DESC';
  const list = rows(sql, ...p).map(b => ({ ...b, overdue: isOverdueBorrow(b), fine: borrowFine(b) }));
  return { borrows: list };
}

function borrow(readerId, bookId){
  const rd = row('SELECT * FROM readers WHERE id=?', readerId);
  const bk = bookById(bookId);
  if(!rd) return { error:'读者不存在' };
  if(!bk) return { error:'图书不存在' };
  if(bk.status === '下架') return { error:'该图书已下架' };
  const active = readerActive(readerId);
  if(active.some(isOverdueBorrow)) return { error:'借阅失败：该读者有逾期未还图书' };
  if(active.length >= MAX_BOOKS) return { error:'借阅失败：已达借阅上限 ' + MAX_BOOKS + ' 本' };
  if(bk.available <= 0) return { error:'借阅失败：该图书已借完' };
  const due = iso(addDays(new Date(), LOAN_DAYS));
  db.prepare('INSERT INTO borrows(book_id,reader_id,borrow_date,due_date,renewed,status,return_date,fine) VALUES(?,?,?,?,0,\'borrowed\',NULL,0)').run(bookId, readerId, today(), due);
  db.prepare('UPDATE books SET available=available-1 WHERE id=?').run(bookId);
  return { ok:true, message:'借阅成功，应还日期 ' + due, dueDate: due };
}

function returnBook(borrowId){
  const b = row('SELECT * FROM borrows WHERE id=?', borrowId);
  if(!b || b.status !== 'borrowed') return { error:'借阅记录不存在或已归还' };
  const overdueDays = Math.max(0, daysSince(b.due_date));
  const fine = overdueDays > 0 ? +(overdueDays * FINE).toFixed(2) : 0;
  db.prepare('UPDATE borrows SET status=\'returned\', return_date=?, fine=? WHERE id=?').run(today(), fine, borrowId);
  db.prepare('UPDATE books SET available=MIN(total, available+1) WHERE id=?').run(b.book_id);
  const wait = row('SELECT * FROM reservations WHERE book_id=? AND status=\'waiting\' ORDER BY id LIMIT 1', b.book_id);
  if(wait){
    db.prepare('UPDATE reservations SET status=\'ready\' WHERE id=?').run(wait.id);
    const bk = bookById(b.book_id);
    db.prepare('INSERT INTO notifications(reader_id,msg,date,read) VALUES(?,?,?,0)').run(wait.reader_id, '您预约的《' + bk.title + '》已归还，现在可以到馆借阅。', today());
  }
  return { ok:true, fine };
}

function renew(borrowId){
  const b = row('SELECT * FROM borrows WHERE id=?', borrowId);
  if(!b || b.status !== 'borrowed') return { error:'借阅记录不存在' };
  if(isOverdueBorrow(b)) return { error:'续借失败：图书已逾期，请先归还' };
  if(b.renewed) return { error:'续借失败：每本仅可续借一次' };
  const wait = row('SELECT COUNT(*) AS c FROM reservations WHERE book_id=? AND status=\'waiting\'', b.book_id);
  if(wait && wait.c > 0) return { error:'续借失败：该图书已被他人预约' };
  const due = iso(addDays(new Date(b.due_date), RENEW_DAYS));
  db.prepare('UPDATE borrows SET due_date=?, renewed=1 WHERE id=?').run(due, borrowId);
  return { ok:true, dueDate: due };
}

function reserve(readerId, bookId){
  const bk = bookById(bookId);
  if(!bk) return { error:'图书不存在' };
  if(bk.available > 0) return { error:'该图书当前可借，可直接借阅' };
  const existed = row('SELECT id FROM reservations WHERE reader_id=? AND book_id=? AND status=\'waiting\'', readerId, bookId);
  if(existed) return { error:'您已预约过这本书' };
  db.prepare('INSERT INTO reservations(book_id,reader_id,date,status) VALUES(?,?,?,\'waiting\')').run(bookId, readerId, today());
  return { ok:true };
}

function cancelReserve(id){
  db.prepare('UPDATE reservations SET status=\'done\' WHERE id=?').run(id);
  return { ok:true };
}

function listReservations(readerId){
  const list = rows('SELECT rs.*, bk.title AS book_title, bk.color AS book_color FROM reservations rs JOIN books bk ON bk.id=rs.book_id WHERE rs.reader_id=? ORDER BY rs.id DESC', readerId);
  return { reservations: list };
}

function listNotifications(readerId){
  return { notifications: rows('SELECT * FROM notifications WHERE reader_id=? ORDER BY id DESC', readerId) };
}

function markRead(id){
  db.prepare('UPDATE notifications SET read=1 WHERE id=?').run(id);
  return { ok:true };
}

function stats(){
  const total = row('SELECT COALESCE(SUM(total),0) AS v FROM books').v;
  const available = row('SELECT COALESCE(SUM(available),0) AS v FROM books').v;
  const active = rows('SELECT * FROM borrows WHERE status=\'borrowed\'');
  const overdue = active.filter(isOverdueBorrow);
  const fineSum = rows('SELECT * FROM borrows').reduce((s,b)=>s+borrowFine(b),0);
  const catRows = rows('SELECT cat, SUM(total) AS n FROM books GROUP BY cat ORDER BY n DESC');
  const cat = catRows.map(c => ({ name:c.cat, value:c.n }));
  const rankRows = rows('SELECT bk.title AS name, COUNT(*) AS value FROM borrows br JOIN books bk ON bk.id=br.book_id GROUP BY br.book_id ORDER BY value DESC LIMIT 5');
  const overdueList = overdue.map(b => ({ reader: (row('SELECT name FROM readers WHERE id=?', b.reader_id)||{}).name, book: bookById(b.book_id).title, dueDate: b.due_date, fine: borrowFine(b) }));
  return { total, available, out: total - available, activeCount: active.length, overdueCount: overdue.length, fineSum: +fineSum.toFixed(2), cat, rank: rankRows, overdueList };
}

function listUsers(){
  return { users: rows('SELECT id,username,name,role,reader_id FROM users ORDER BY id') };
}

function changeRole(id, role){
  const u = row('SELECT * FROM users WHERE id=?', id);
  if(!u) return { error:'账号不存在' };
  if(u.role === 'super') return { error:'不能修改超级管理员的角色' };
  if(!['admin','reader'].includes(role)) return { error:'角色不合法' };
  db.prepare('UPDATE users SET role=? WHERE id=?').run(role, id);
  return { ok:true };
}

module.exports = {
  ensureSeeded, reset, login, listBooks, bookById, createBook, updateBook, toggleBook,
  listReaders, createReader, listBorrows, borrow, returnBook, renew, reserve, cancelReserve,
  listReservations, listNotifications, markRead, stats, listUsers, changeRole,
  LOAN_DAYS, MAX_BOOKS, FINE
};