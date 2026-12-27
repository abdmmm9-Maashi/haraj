import { uid, now } from './util.js';

export const CATEGORIES = [
  ['electronics', 'إلكترونيات', '📺'], ['phones', 'جوالات', '📱'], ['cars', 'سيارات وقطع', '🚗'], ['furniture', 'أثاث ومنزل', '🛋️'],
  ['appliances', 'أجهزة كهربائية', '🧺'], ['fashion', 'ملابس وساعات', '👔'], ['tools', 'عدد وأدوات', '🛠️'], ['games', 'ألعاب وهوايات', '🎮'],
  ['antiques', 'تحف ومقتنيات', '🏺'], ['other', 'أخرى', '📦'],
];
// نطاق كل مدينة بالكيلومتر (يعدّله المشرف العام من لوحة التحكم)
export const ZONES = [
  ['riyadh', 'الرياض', 24.7136, 46.6753, 50], ['jeddah', 'جدة', 21.4858, 39.1925, 40], ['makkah', 'مكة المكرمة', 21.3891, 39.8579, 30],
  ['madinah', 'المدينة المنورة', 24.5247, 39.5692, 30], ['dammam', 'الدمام', 26.4207, 50.0888, 30], ['khobar', 'الخبر', 26.2172, 50.1971, 20],
  ['taif', 'الطائف', 21.2854, 40.4183, 25], ['abha', 'أبها', 18.2164, 42.5053, 20], ['khamis', 'خميس مشيط', 18.3093, 42.7298, 20],
  ['tabuk', 'تبوك', 28.3838, 36.555, 30], ['buraydah', 'بريدة', 26.326, 43.975, 30], ['najran', 'نجران', 17.4917, 44.1322, 25],
  ['jazan', 'جازان', 16.8892, 42.5511, 25], ['hail', 'حائل', 27.5114, 41.7208, 30],
];

export async function seed(db, cfg) {
  if (!(await db.get('SELECT 1 AS x FROM categories LIMIT 1'))) {
    for (const [i, c] of CATEGORIES.entries()) await db.run('INSERT INTO categories (id,name,icon,sort) VALUES (?,?,?,?)', [...c, i]);
  }
  if (!(await db.get("SELECT 1 AS x FROM categories WHERE id='digital'"))) await db.run("INSERT INTO categories (id,name,icon,sort) VALUES ('digital','منتج رقمي (بطاقات شحن / اشتراكات)','💳',99)");
  if (!(await db.get('SELECT 1 AS x FROM zones LIMIT 1'))) {
    for (const z of ZONES) await db.run('INSERT INTO zones (id,name,lat,lng,radius_km) VALUES (?,?,?,?,?)', z);
  }
  if (cfg.adminPhone && !(await db.get('SELECT 1 AS x FROM users WHERE phone=?', [cfg.adminPhone]))) {
    await db.run("INSERT INTO users (id,phone,name,role,created_at) VALUES (?,?,?,'admin',?)", [uid(), cfg.adminPhone, 'المشرف العام', now()]);
  }
}
