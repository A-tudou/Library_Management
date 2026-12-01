// db.js —— Cloudflare D1 数据层（异步版本）
// 与本地 server/db.js 逻辑一致，但数据库为 D1 绑定（env.DB），所有访问均为 async。

const LOAN_DAYS = 30;
const MAX_BOOKS = 5;
const FINE = 0.1;
const RENEW_DAYS = 30;

const DAY = 86400000;
function iso(d){ return d.toISOString().slice(0,10); }
function addDays(d, n){ const x = new Date(d.getTime()); x.setDate(x.getDate() + n); return x; }
function today(){ return iso(new Date()); }
function daysSince(dueIso){ return Math.round((new Date() - new Date(dueIso)) / DAY); }

// ---------- 密码哈希（Web Crypto PBKDF2） ----------
const enc = new TextEncoder();
function bytesToHex(b){ return Array.from(b).map(x => x.toString(16).padStart(2,'0')).join(''); }
function hexToBytes(h){
  const b = new Uint8Array(h.length / 2);
  for(let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i*2, 2), 16);
  return b;
}
async function hashPw(pw){
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name:'PBKDF2', salt: salt, iterations: 60000, hash:'SHA-256' }, key, 256);
  return bytesToHex(salt) + ':' + bytesToHex(new Uint8Array(bits));
}
async function verifyPw(pw, stored){
  const parts = String(stored).split(':');
  if(parts.length !== 2) return false;
  const salt = hexToBytes(parts[0]);
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name:'PBKDF2', salt: salt, iterations: 60000, hash:'SHA-256' }, key, 256);
  return bytesToHex(new Uint8Array(bits)) === parts[1];
}

// ---------- 查询辅助 ----------
function stmt(db, sql, params){
  return params.length ? db.prepare(sql).bind(...params) : db.prepare(sql);
}
async function one(db, sql, ...params){ return await stmt(db, sql, params).first(); }
async function many(db, sql, ...params){ return (await stmt(db, sql, params).all()).results; }

// ---------- 建表 ----------
async function ensureSchema(db){
  // D1 的 exec() 按换行符 \n 拆分多条语句，因此每条语句必须写成单行。
  const statements = [
    'CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, reader_id INTEGER)',
    'CREATE TABLE IF NOT EXISTS readers(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, card_no TEXT NOT NULL, phone TEXT)',
    'CREATE TABLE IF NOT EXISTS books(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, author TEXT, isbn TEXT, cat TEXT, publisher TEXT, year TEXT, location TEXT, call_no TEXT, intro TEXT, total INTEGER DEFAULT 1, available INTEGER DEFAULT 1, status TEXT DEFAULT \'normal\', color TEXT, cover TEXT)',
    'CREATE TABLE IF NOT EXISTS borrows(id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER NOT NULL, reader_id INTEGER NOT NULL, borrow_date TEXT, due_date TEXT, renewed INTEGER DEFAULT 0, status TEXT DEFAULT \'borrowed\', return_date TEXT, fine REAL DEFAULT 0)',
    'CREATE TABLE IF NOT EXISTS reservations(id INTEGER PRIMARY KEY AUTOINCREMENT, book_id INTEGER NOT NULL, reader_id INTEGER NOT NULL, date TEXT, status TEXT DEFAULT \'waiting\')',
    'CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT, reader_id INTEGER NOT NULL, msg TEXT, date TEXT, read INTEGER DEFAULT 0)'
  ];
  await db.exec(statements.join('\n'));
  await ensureColumn(db, 'borrows', 'overdue_notified', 'INTEGER DEFAULT 0');
  await ensureColumn(db, 'books', 'cover', 'TEXT');
}

// 轻量迁移：列不存在时 ALTER TABLE 添加（用于已部署的老库补列）
async function ensureColumn(db, table, column, decl){
  const cols = await many(db, 'PRAGMA table_info(' + table + ')');
  if(!cols.some(c => c.name === column)){
    await db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + decl);
  }
}

// ---------- 种子数据 ----------
async function reset(db){
  await db.batch([
    db.prepare('DELETE FROM borrows'),
    db.prepare('DELETE FROM reservations'),
    db.prepare('DELETE FROM notifications'),
    db.prepare('DELETE FROM books'),
    db.prepare('DELETE FROM readers'),
    db.prepare('DELETE FROM users')
  ]);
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
  const bookIds = [];
  for(const b of books){
    const r = await insBook.bind(b.title,b.author,b.isbn,b.cat,b.publisher,b.year,b.location,b.call_no,b.intro,b.total,b.available,b.status,b.color).run();
    bookIds.push(r.meta.last_row_id);
  }
  const b1 = bookIds[0], b2 = bookIds[1], b3 = bookIds[2], b4 = bookIds[3], b5 = bookIds[4];
  const b6 = bookIds[5], b7 = bookIds[6], b8 = bookIds[7], b9 = bookIds[8], b10 = bookIds[9];

  const insReader = db.prepare('INSERT INTO readers(name,card_no,phone) VALUES(?,?,?)');
  const r1 = (await insReader.bind('张三','R2024001','13800000001').run()).meta.last_row_id;
  const r2 = (await insReader.bind('李四','R2024002','13800000002').run()).meta.last_row_id;
  const r3 = (await insReader.bind('王五','R2024003','13800000003').run()).meta.last_row_id;

  const insUser = db.prepare('INSERT INTO users(username,password,name,role,reader_id) VALUES(?,?,?,?,?)');
  await insUser.bind('admin', await hashPw('admin123'), '系统管理员', 'super', null).run();
  await insUser.bind('lib', await hashPw('lib123'), '王馆员', 'admin', null).run();
  await insUser.bind('zhang', await hashPw('123456'), '张三', 'reader', r1).run();
  await insUser.bind('li', await hashPw('123456'), '李四', 'reader', r2).run();
  await insUser.bind('wang', await hashPw('123456'), '王五', 'reader', r3).run();

  const insBorrow = db.prepare('INSERT INTO borrows(book_id,reader_id,borrow_date,due_date,renewed,status,return_date,fine) VALUES(?,?,?,?,?,?,?,?)');
  await insBorrow.bind(b1, r1, d(-20), d(10), 0, 'borrowed', null, 0).run();
  await insBorrow.bind(b2, r1, d(-40), d(-10), 0, 'borrowed', null, 0).run();   // 已逾期
  await insBorrow.bind(b9, r1, d(-8), d(22), 0, 'borrowed', null, 0).run();
  await insBorrow.bind(b4, r2, d(-5), d(25), 0, 'borrowed', null, 0).run();
  await insBorrow.bind(b9, r3, d(-8), d(22), 0, 'borrowed', null, 0).run();
  await insBorrow.bind(b6, r2, d(-50), d(-20), 0, 'returned', d(-18), 0.2).run();

  await db.prepare('INSERT INTO reservations(book_id,reader_id,date,status) VALUES(?,?,?,?)').bind(b9, r2, d(-3), 'waiting').run();
  await db.prepare('INSERT INTO notifications(reader_id,msg,date,read) VALUES(?,?,?,?)').bind(r1, '您借阅的《活着》已逾期 10 天，请尽快归还并按 0.1 元/天 缴纳滞纳金。', d(-1), 0).run();
  await db.prepare('INSERT INTO notifications(reader_id,msg,date,read) VALUES(?,?,?,?)').bind(r1, '您借阅的《三体》将于 ' + d(10) + ' 到期，请按时归还。', d(-2), 0).run();
}

async function ensureSeeded(db){
  const row = await one(db, 'SELECT COUNT(*) AS c FROM books');
  if(!row || row.c === 0) await reset(db);
}

// ---------- 借阅状态计算 ----------
function isOverdueBorrow(b){ return b.status === 'borrowed' && today() > b.due_date; }
function borrowFine(b){
  if(b.status === 'returned') return b.fine || 0;
  if(isOverdueBorrow(b)) return +(Math.max(0, daysSince(b.due_date)) * FINE).toFixed(2);
  return 0;
}

// ---------- 对外 API（async，纯 JS 对象） ----------
async function login(db, username, password){
  const u = await one(db, 'SELECT * FROM users WHERE username=?', username);
  if(!u || !(await verifyPw(password, u.password))) return { error:'账号或密码错误' };
  let phone = '';
  if(u.reader_id){ const r = await one(db, 'SELECT phone FROM readers WHERE id=?', u.reader_id); phone = (r && r.phone) || ''; }
  return { user: { id:u.id, username:u.username, name:u.name, role:u.role, readerId:u.reader_id, phone } };
}

async function getUserById(db, id){
  const u = await one(db, 'SELECT id,username,name,role,reader_id FROM users WHERE id=?', id);
  if(!u) return null;
  let phone = '';
  if(u.reader_id){ const r = await one(db, 'SELECT phone FROM readers WHERE id=?', u.reader_id); phone = (r && r.phone) || ''; }
  u.phone = phone;
  return u;
}

async function listBooks(db){
  return { books: await many(db, 'SELECT * FROM books ORDER BY id') };
}

async function bookById(db, id){ return await one(db, 'SELECT * FROM books WHERE id=?', id); }

async function createBook(db, d){
  const title = (d.title||'').trim();
  if(!title) return { error:'请填写书名' };
  const total = Math.max(1, parseInt(d.total,10) || 1);
  const colors = ['#4A7BA6','#C4704F','#3E8E7E','#5A5FC9','#9A6A4F','#4F7C6B','#B8863E','#B04A5A','#6B5AAA','#4F8A6B'];
  const r = await db.prepare('INSERT INTO books(title,author,isbn,cat,publisher,year,location,call_no,intro,total,available,status,color,cover) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(title, d.author||'', d.isbn||'', d.cat||'未分类', d.publisher||'', d.year||'', d.location||'', d.callNo||'', d.intro||'', total, total, 'normal', colors[Math.floor(Math.random()*colors.length)], (d.cover||'').trim()).run();
  return { ok:true, book: await bookById(db, r.meta.last_row_id) };
}

// 简易 CSV 解析：支持 UTF-8 BOM、双引号包裹字段、\r\n 与 \n 换行
function parseCSV(text){
  if(!text) return [];
  if(text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = [];
  let row = [], field = '', inQ = false;
  for(let i = 0; i < text.length; i++){
    const c = text[i];
    if(inQ){
      if(c === '"'){
        if(text[i+1] === '"'){ field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else if(c === '"'){
      inQ = true;
    } else if(c === ','){
      row.push(field); field = '';
    } else if(c === '\n' || c === '\r'){
      if(c === '\r' && text[i+1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else {
      field += c;
    }
  }
  if(field.length || row.length){ row.push(field); rows.push(row); }
  return rows;
}

// 批量导入：列顺序 书名,作者,ISBN,分类,出版社,年份,索书号,馆藏位置,总册数,简介
async function importBooks(db, csvText){
  const rows = parseCSV(String(csvText || ''));
  let start = 0;
  if(rows.length && rows[0].some(c => /书名|title/i.test(c))) start = 1;
  let imported = 0;
  const errors = [];
  const colors = ['#4A7BA6','#C4704F','#3E8E7E','#5A5FC9','#9A6A4F','#4F7C6B','#B8863E','#B04A5A','#6B5AAA','#4F8A6B'];
  for(let i = start; i < rows.length; i++){
    const r = rows[i];
    if(!r.length || r.every(c => !c.trim())) continue;
    const title = (r[0] || '').trim();
    if(!title){ errors.push('第 ' + (i+1) + ' 行缺少书名，已跳过'); continue; }
    const total = Math.max(1, parseInt(r[8], 10) || 1);
    try {
      await db.prepare('INSERT INTO books(title,author,isbn,cat,publisher,year,location,call_no,intro,total,available,status,color,cover) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(title, (r[1]||'').trim(), (r[2]||'').trim(), (r[3]||'').trim() || '未分类', (r[4]||'').trim(), (r[5]||'').trim(), (r[7]||'').trim(), (r[6]||'').trim(), (r[9]||'').trim(), total, total, 'normal', colors[Math.floor(Math.random()*colors.length)], '').run();
      imported++;
    } catch(e){
      errors.push('第 ' + (i+1) + ' 行入库失败：' + (e && e.message ? e.message : e));
    }
  }
  return { ok:true, imported, errors };
}

async function updateBook(db, id, d){
  const b = await bookById(db, id);
  if(!b) return { error:'图书不存在' };
  const total = Math.max(1, parseInt(d.total,10) || b.total);
  const diff = total - b.total;
  const available = Math.max(0, Math.min(total, b.available + diff));
  await db.prepare('UPDATE books SET title=?,author=?,isbn=?,cat=?,publisher=?,year=?,location=?,call_no=?,intro=?,total=?,available=?,cover=? WHERE id=?')
    .bind((d.title||'').trim() || b.title, d.author ?? b.author, d.isbn ?? b.isbn, d.cat ?? b.cat, d.publisher ?? b.publisher, d.year ?? b.year, d.location ?? b.location, d.callNo ?? b.call_no, d.intro ?? b.intro, total, available, (d.cover === undefined ? b.cover : (d.cover||'').trim()), id).run();
  return { ok:true, book: await bookById(db, id) };
}

async function toggleBook(db, id){
  const b = await bookById(db, id);
  if(!b) return { error:'图书不存在' };
  const next = b.status === '下架' ? 'normal' : '下架';
  await db.prepare('UPDATE books SET status=? WHERE id=?').bind(next, id).run();
  return { ok:true, book: await bookById(db, id) };
}

async function listReaders(db){
  const readers = await many(db, `SELECT r.*, u.id AS user_id, u.username FROM readers r LEFT JOIN users u ON u.reader_id = r.id ORDER BY r.id`);
  for(const r of readers){
    const active = await many(db, "SELECT * FROM borrows WHERE reader_id=? AND status='borrowed'", r.id);
    const overdue = active.filter(isOverdueBorrow).length;
    const fine = active.reduce((s,b)=>s+borrowFine(b), 0);
    r.inBorrow = active.length; r.overdue = overdue; r.fine = +fine.toFixed(2);
    r.hasAccount = !!r.user_id;
    r.username = r.username || '';
  }
  return { readers };
}

async function createReader(db, d){
  const name = (d.name||'').trim();
  if(!name) return { error:'请填写姓名' };
  const cardNo = 'R' + String(Date.now()).slice(-6);
  const r = await db.prepare('INSERT INTO readers(name,card_no,phone) VALUES(?,?,?)').bind(name, cardNo, d.phone||'').run();
  const readerId = r.meta.last_row_id;
  let user = null;
  // 如果提供了用户名密码，同时创建登录账号
  if(d.username && d.password){
    const username = String(d.username).trim();
    const password = String(d.password);
    if(username.length < 3) return { error:'用户名至少 3 位' };
    if(password.length < 6) return { error:'密码至少 6 位' };
    const exist = await one(db, 'SELECT id FROM users WHERE username=?', username);
    if(exist) return { error:'用户名已存在' };
    const hashed = await hashPw(password);
    const ur = await db.prepare('INSERT INTO users(username,password,name,role,reader_id) VALUES(?,?,?,?,?)')
      .bind(username, hashed, name, 'reader', readerId).run();
    user = { id: ur.meta.last_row_id, username, name, role: 'reader', readerId };
  }
  const reader = await one(db, 'SELECT * FROM readers WHERE id=?', readerId);
  return { ok:true, reader, user };
}

async function listBorrows(db, q){
  let sql = 'SELECT br.*, bk.title AS book_title, bk.color AS book_color, rd.name AS reader_name FROM borrows br JOIN books bk ON bk.id=br.book_id JOIN readers rd ON rd.id=br.reader_id';
  const cond = []; const params = [];
  if(q.readerId){ cond.push('br.reader_id=?'); params.push(Number(q.readerId)); }
  if(q.status){ cond.push('br.status=?'); params.push(q.status); }
  if(cond.length) sql += ' WHERE ' + cond.join(' AND ');
  sql += ' ORDER BY br.id DESC';
  const list = await many(db, sql, ...params);
  return { borrows: list.map(b => ({ ...b, overdue: isOverdueBorrow(b), fine: borrowFine(b) })) };
}

async function listBorrowsPaged(db, q){
  const page = Math.max(1, Number(q.page) || 1);
  const pageSize = Math.min(100, Math.max(5, Number(q.pageSize) || 10));
  const offset = (page - 1) * pageSize;
  let sql = 'SELECT br.*, bk.title AS book_title, bk.author AS book_author, bk.color AS book_color, rd.name AS reader_name, rd.card_no AS reader_card FROM borrows br JOIN books bk ON bk.id=br.book_id JOIN readers rd ON rd.id=br.reader_id';
  const cond = []; const params = [];
  if(q.readerId){ cond.push('br.reader_id=?'); params.push(Number(q.readerId)); }
  if(q.status === 'overdue'){
    cond.push("br.status='borrowed' AND br.due_date < ?"); params.push(today());
  } else if(q.status && q.status !== 'all'){
    cond.push('br.status=?'); params.push(q.status);
  }
  if(q.kw){
    cond.push('(bk.title LIKE ? OR bk.author LIKE ? OR rd.name LIKE ? OR rd.card_no LIKE ?)');
    const kw = '%' + q.kw + '%';
    params.push(kw, kw, kw, kw);
  }
  if(q.borrowDateFrom){ cond.push('br.borrow_date >= ?'); params.push(q.borrowDateFrom); }
  if(q.borrowDateTo){ cond.push('br.borrow_date <= ?'); params.push(q.borrowDateTo); }
  if(cond.length) sql += ' WHERE ' + cond.join(' AND ');
  const countSql = 'SELECT COUNT(*) AS c FROM (' + sql + ')';
  const totalRow = await one(db, countSql, ...params);
  const total = Number(totalRow.c) || 0;
  const listSql = sql + ' ORDER BY br.id DESC LIMIT ? OFFSET ?';
  const list = await many(db, listSql, ...params, pageSize, offset);
  return {
    borrows: list.map(b => ({ ...b, overdue: isOverdueBorrow(b), fine: borrowFine(b) })),
    total, page, pageSize,
    totalPages: Math.ceil(total / pageSize) || 1
  };
}

async function borrow(db, readerId, bookId){
  const rd = await one(db, 'SELECT * FROM readers WHERE id=?', readerId);
  const bk = await bookById(db, bookId);
  if(!rd) return { error:'读者不存在' };
  if(!bk) return { error:'图书不存在' };
  if(bk.status === '下架') return { error:'该图书已下架' };
  const active = await many(db, "SELECT * FROM borrows WHERE reader_id=? AND status='borrowed'", readerId);
  if(active.some(isOverdueBorrow)) return { error:'借阅失败：该读者有逾期未还图书' };
  if(active.length >= MAX_BOOKS) return { error:'借阅失败：已达借阅上限 ' + MAX_BOOKS + ' 本' };
  const ready = await one(db, "SELECT * FROM reservations WHERE book_id=? AND status='ready' ORDER BY id LIMIT 1", bookId);
  if(ready && ready.reader_id !== readerId) return { error:'该图书已被其他读者预约待领，暂不可借' };
  if(bk.available <= 0) return { error:'借阅失败：该图书已借完' };
  const due = iso(addDays(new Date(), LOAN_DAYS));
  await db.prepare("INSERT INTO borrows(book_id,reader_id,borrow_date,due_date,renewed,status,return_date,fine) VALUES(?,?,?,?,0,'borrowed',NULL,0)").bind(bookId, readerId, today(), due).run();
  await db.prepare('UPDATE books SET available=available-1 WHERE id=?').bind(bookId).run();
  if(ready && ready.reader_id === readerId){
    await db.prepare("UPDATE reservations SET status='done' WHERE id=?").bind(ready.id).run();
  }
  return { ok:true, message:'借阅成功，应还日期 ' + due, dueDate: due };
}

async function returnBook(db, borrowId){
  const b = await one(db, 'SELECT * FROM borrows WHERE id=?', borrowId);
  if(!b || b.status !== 'borrowed') return { error:'借阅记录不存在或已归还' };
  const overdueDays = Math.max(0, daysSince(b.due_date));
  const fine = overdueDays > 0 ? +(overdueDays * FINE).toFixed(2) : 0;
  await db.prepare("UPDATE borrows SET status='returned', return_date=?, fine=? WHERE id=?").bind(today(), fine, borrowId).run();
  await db.prepare('UPDATE books SET available=MIN(total, available+1) WHERE id=?').bind(b.book_id).run();
  const wait = await one(db, "SELECT * FROM reservations WHERE book_id=? AND status='waiting' ORDER BY id LIMIT 1", b.book_id);
  if(wait){
    await db.prepare("UPDATE reservations SET status='ready' WHERE id=?").bind(wait.id).run();
    const bk = await bookById(db, b.book_id);
    await db.prepare('INSERT INTO notifications(reader_id,msg,date,read) VALUES(?,?,?,0)').bind(wait.reader_id, '您预约的《' + bk.title + '》已归还，现在可以到馆借阅。', today()).run();
  }
  return { ok:true, fine };
}

async function renew(db, borrowId){
  const b = await one(db, 'SELECT * FROM borrows WHERE id=?', borrowId);
  if(!b || b.status !== 'borrowed') return { error:'借阅记录不存在' };
  if(isOverdueBorrow(b)) return { error:'续借失败：图书已逾期，请先归还' };
  if(b.renewed) return { error:'续借失败：每本仅可续借一次' };
  const wait = await one(db, "SELECT COUNT(*) AS c FROM reservations WHERE book_id=? AND status='waiting'", b.book_id);
  if(wait && wait.c > 0) return { error:'续借失败：该图书已被他人预约' };
  const due = iso(addDays(new Date(b.due_date), RENEW_DAYS));
  await db.prepare('UPDATE borrows SET due_date=?, renewed=1 WHERE id=?').bind(due, borrowId).run();
  return { ok:true, dueDate: due };
}

async function reserve(db, readerId, bookId){
  const bk = await bookById(db, bookId);
  if(!bk) return { error:'图书不存在' };
  if(bk.available > 0) return { error:'该图书当前可借，可直接借阅' };
  const existed = await one(db, "SELECT id FROM reservations WHERE reader_id=? AND book_id=? AND status='waiting'", readerId, bookId);
  if(existed) return { error:'您已预约过这本书' };
  await db.prepare("INSERT INTO reservations(book_id,reader_id,date,status) VALUES(?,?,?,'waiting')").bind(bookId, readerId, today()).run();
  return { ok:true };
}

async function cancelReserve(db, id){
  await db.prepare("UPDATE reservations SET status='done' WHERE id=?").bind(id).run();
  return { ok:true };
}

async function listReservations(db, readerId){
  const list = await many(db, 'SELECT rs.*, bk.title AS book_title, bk.color AS book_color FROM reservations rs JOIN books bk ON bk.id=rs.book_id WHERE rs.reader_id=? ORDER BY rs.id DESC', readerId);
  return { reservations: list };
}

async function listNotifications(db, readerId){
  return { notifications: await many(db, 'SELECT * FROM notifications WHERE reader_id=? ORDER BY id DESC', readerId) };
}

async function markRead(db, id){
  await db.prepare('UPDATE notifications SET read=1 WHERE id=?').bind(id).run();
  return { ok:true };
}

async function stats(db){
  const total = (await one(db, 'SELECT COALESCE(SUM(total),0) AS v FROM books')).v;
  const available = (await one(db, 'SELECT COALESCE(SUM(available),0) AS v FROM books')).v;
  const active = await many(db, "SELECT * FROM borrows WHERE status='borrowed'");
  const overdue = active.filter(isOverdueBorrow);
  const allBorrows = await many(db, 'SELECT * FROM borrows');
  const fineSum = allBorrows.reduce((s,b)=>s+borrowFine(b), 0);
  const catRows = await many(db, 'SELECT cat, SUM(total) AS n FROM books GROUP BY cat ORDER BY n DESC');
  const cat = catRows.map(c => ({ name:c.cat, value:c.n }));
  const rankRows = await many(db, 'SELECT bk.title AS name, COUNT(*) AS value FROM borrows br JOIN books bk ON bk.id=br.book_id GROUP BY br.book_id ORDER BY value DESC LIMIT 5');
  const overdueList = [];
  for(const b of overdue){
    const r = await one(db, 'SELECT name FROM readers WHERE id=?', b.reader_id);
    const bk = await bookById(db, b.book_id);
    overdueList.push({ reader: r ? r.name : '', book: bk ? bk.title : '', dueDate: b.due_date, fine: borrowFine(b) });
  }
  return { total, available, out: total - available, activeCount: active.length, overdueCount: overdue.length, fineSum: +fineSum.toFixed(2), cat, rank: rankRows, overdueList };
}

async function listUsers(db){
  const rows = await many(db, 'SELECT u.id,u.username,u.name,u.role,u.reader_id,r.card_no FROM users u LEFT JOIN readers r ON r.id=u.reader_id ORDER BY u.id');
  return { users: rows.map(u => ({ ...u, readerId: u.reader_id, cardNo: u.card_no })) };
}

async function createUser(db, d){
  const username = (d.username||'').trim();
  const password = String(d.password || '');
  const name = (d.name||'').trim();
  const role = d.role || 'reader';
  if(!username) return { error:'请填写用户名' };
  if(username.length < 3) return { error:'用户名至少 3 位' };
  if(password.length < 6) return { error:'密码至少 6 位' };
  if(!name) return { error:'请填写姓名' };
  if(!['admin','reader'].includes(role)) return { error:'角色不合法' };
  const exist = await one(db, 'SELECT id FROM users WHERE username=?', username);
  if(exist) return { error:'用户名已存在' };
  const hashed = await hashPw(password);
  let readerId = d.readerId ? Number(d.readerId) : null;
  // 如果角色是 reader 但没给 reader_id，自动创建读者档案
  if(role === 'reader' && !readerId){
    const cardNo = 'R' + String(Date.now()).slice(-6);
    const rr = await db.prepare('INSERT INTO readers(name,card_no,phone) VALUES(?,?,?)').bind(name, cardNo, d.phone||'').run();
    readerId = rr.meta.last_row_id;
  }
  const r = await db.prepare('INSERT INTO users(username,password,name,role,reader_id) VALUES(?,?,?,?,?)')
    .bind(username, hashed, name, role, readerId).run();
  return { ok:true, userId: r.meta.last_row_id, readerId };
}

async function resetUserPassword(db, userId, newPassword){
  const u = await one(db, 'SELECT * FROM users WHERE id=?', userId);
  if(!u) return { error:'账号不存在' };
  const np = String(newPassword || '');
  if(np.length < 6) return { error:'新密码至少 6 位' };
  await db.prepare('UPDATE users SET password=? WHERE id=?').bind(await hashPw(np), userId).run();
  return { ok:true };
}

async function createAccountForReader(db, readerId, d){
  const reader = await one(db, 'SELECT * FROM readers WHERE id=?', readerId);
  if(!reader) return { error:'读者不存在' };
  const exist = await one(db, 'SELECT id FROM users WHERE reader_id=?', readerId);
  if(exist) return { error:'该读者已有登录账号' };
  const username = (d.username||'').trim();
  const password = String(d.password || '');
  if(username.length < 3) return { error:'用户名至少 3 位' };
  if(password.length < 6) return { error:'密码至少 6 位' };
  const unameExist = await one(db, 'SELECT id FROM users WHERE username=?', username);
  if(unameExist) return { error:'用户名已存在' };
  const hashed = await hashPw(password);
  const r = await db.prepare('INSERT INTO users(username,password,name,role,reader_id) VALUES(?,?,?,?,?)')
    .bind(username, hashed, reader.name, 'reader', readerId).run();
  return { ok:true, userId: r.meta.last_row_id, username };
}

async function changeRole(db, id, role){
  const u = await one(db, 'SELECT * FROM users WHERE id=?', id);
  if(!u) return { error:'账号不存在' };
  if(u.role === 'super') return { error:'不能修改超级管理员的角色' };
  if(!['admin','reader'].includes(role)) return { error:'角色不合法' };
  await db.prepare('UPDATE users SET role=? WHERE id=?').bind(role, id).run();
  return { ok:true };
}

async function changePassword(db, userId, oldPw, newPw){
  const u = await one(db, 'SELECT * FROM users WHERE id=?', userId);
  if(!u) return { error:'账号不存在' };
  if(!(await verifyPw(oldPw || '', u.password))) return { error:'原密码错误' };
  const np = String(newPw || '');
  if(np.length < 6) return { error:'新密码至少 6 位' };
  if(np === oldPw) return { error:'新密码不能与原密码相同' };
  await db.prepare('UPDATE users SET password=? WHERE id=?').bind(await hashPw(np), userId).run();
  return { ok:true };
}

async function updateProfile(db, userId, name, phone){
  const u = await one(db, 'SELECT * FROM users WHERE id=?', userId);
  if(!u) return { error:'账号不存在' };
  const nm = (name == null ? '' : String(name).trim());
  if(nm){
    await db.prepare('UPDATE users SET name=? WHERE id=?').bind(nm, userId).run();
  }
  if(u.reader_id && phone != null){
    await db.prepare('UPDATE readers SET phone=? WHERE id=?').bind(String(phone).trim(), u.reader_id).run();
  }
  const nu = await getUserById(db, userId);
  return { ok:true, user: { id:nu.id, username:nu.username, name:nu.name, role:nu.role, readerId:nu.reader_id, phone: nu.phone || '' } };
}

async function remindOverdue(db){
  const active = await many(db, "SELECT * FROM borrows WHERE status='borrowed'");
  let count = 0;
  for(const b of active){
    if(!isOverdueBorrow(b) || b.overdue_notified) continue;
    const bk = await bookById(db, b.book_id);
    const days = daysSince(b.due_date);
    const fine = +(days * FINE).toFixed(2);
    await db.prepare('INSERT INTO notifications(reader_id,msg,date,read) VALUES(?,?,?,0)')
      .bind(b.reader_id, '【逾期催还】您借阅的《' + (bk ? bk.title : '图书') + '》已逾期 ' + days + ' 天，滞纳金已累计至 ￥' + fine + ' 元，请尽快归还。', today()).run();
    await db.prepare('UPDATE borrows SET overdue_notified=1 WHERE id=?').bind(b.id).run();
    count++;
  }
  return { ok:true, count };
}

export {
  ensureSchema, ensureSeeded, reset, login, getUserById,
  listBooks, bookById, createBook, importBooks, updateBook, toggleBook,
  listReaders, createReader, createAccountForReader, listBorrows, listBorrowsPaged, borrow, returnBook, renew,
  reserve, cancelReserve, listReservations, listNotifications, markRead,
  stats, listUsers, createUser, resetUserPassword, changeRole, changePassword, updateProfile, remindOverdue,
  LOAN_DAYS, MAX_BOOKS, FINE
}