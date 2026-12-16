// 每天从锦鲤岗位开放接口拉校招、实习在招岗位，生成 README.md 和 jobs.json。
// 总仓库和 16 个分方向仓库共用这份脚本，各仓库的 config.json 决定生成哪一份：
//   总仓库 {}；分方向仓库 {"direction":"Product","type":"Internship"}。
// 只用 Node 自带模块。密钥从环境变量 JINLI_API_KEY 读，放在仓库 Actions secrets 里。
import { readFile, writeFile } from 'node:fs/promises';

const API = process.env.JINLI_API_BASE || 'https://api.jinliqiuzhi.com/v1';
const KEY = process.env.JINLI_API_KEY;
const SITE = 'https://jinliqiuzhi.com';
const ORG = 'https://github.com/DeepLangAI';
const PAGE_SIZE = 100; // 开放接口单页上限
const MAX_PER_COMPANY = 5; // 同一公司最多 5 条，避免一家批量发布的公司占满清单（12-16 首跑时一家占了几十条）

// 分方向仓库照 jobright 按方向 × 校招 / 实习拆（2026-12-16 郭俊枫提出），只拆岗位量够的 8 个方向
const DIRECTIONS = [
  { slug: 'Tech', category: '技术', name: '技术' },
  { slug: 'Product', category: '产品', name: '产品' },
  { slug: 'Design', category: '设计', name: '设计' },
  { slug: 'Operations', category: '客服/运营', name: '运营客服' },
  { slug: 'Marketing', category: '市场/公关/广告', name: '市场公关' },
  { slug: 'HR-Finance-Admin', category: '人力/财务/行政', name: '人力财务行政' },
  { slug: 'Sales', category: '销售', name: '销售' },
  { slug: 'Finance', category: '金融', name: '金融' },
];
const TYPES = [
  { slug: 'Campus', value: 'campus', name: '校招' },
  { slug: 'Internship', value: 'intern', name: '实习' },
];
const INDEX_REPO = 'jinliqiuzhi-2027-Campus-Jobs';
const repoOf = (d, t) => `jinliqiuzhi-2027-${d.slug}-${t.slug}`;

if (!KEY) throw new Error('缺少环境变量 JINLI_API_KEY');
const config = JSON.parse(await readFile('config.json', 'utf8'));
const direction = config.direction && DIRECTIONS.find((d) => d.slug === config.direction);
const type = config.type && TYPES.find((t) => t.slug === config.type);
if (config.direction && (!direction || !type)) throw new Error(`config.json 无效：${JSON.stringify(config)}`);

// 总仓库：近 7 天、300 条、按一级职类分组；分方向仓库一周新岗位少，放宽到近 30 天、200 条、按二级方向分组
// （2026-12-16 牛马方案，郭俊枫定「按推荐来」）
const plan = direction
  ? {
    windowDays: 30, maxJobs: 200, maxPages: 5, groupBy: 'subcategory',
    recruitTypes: type.value, categoryPath: direction.category,
    campaign: `2027_${direction.slug}_${type.slug}`.toLowerCase(),
    title: `2027 ${direction.name}${type.name}岗位清单（每日更新）`,
    scope: `${direction.name}方向的${type.name}岗位`,
  }
  : {
    windowDays: 7, maxJobs: 300, maxPages: 10, groupBy: 'category',
    recruitTypes: 'campus,intern', categoryPath: null,
    campaign: '2027_campus',
    title: '2027 校招、秋招、实习岗位清单（每日更新）',
    scope: '校招和实习岗位',
  };
// 接口调用量：总仓库每天最多 10 次、分方向每个最多 5 次，合计每月不超过约 2700 次，在后台给这把密钥的月额度 3000 次以内

const beijingDate = (date) => new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
const today = beijingDate(new Date());
const from = beijingDate(new Date(Date.now() - (plan.windowDays - 1) * 86400_000));

async function page(n) {
  const params = new URLSearchParams({
    recruit_types: plan.recruitTypes, posted_from: from, posted_to: today, sort: 'recent', page: String(n), size: String(PAGE_SIZE),
  });
  if (plan.categoryPath) params.set('category_paths', plan.categoryPath);
  const res = await fetch(`${API}/jobs?${params}`, {
    headers: { Authorization: `Bearer ${KEY}`, 'X-Request-Id': `github-joblist-${plan.campaign}-${today}-${n}` },
  });
  if (!res.ok) throw new Error(`岗位接口 ${res.status}：${(await res.text()).slice(0, 300)}`);
  return res.json();
}

const jobs = [];
const perCompany = new Map();
for (let n = 1; n <= plan.maxPages && jobs.length < plan.maxJobs; n++) {
  const body = await page(n);
  for (const job of body.items) {
    const company = job.brand || job.company;
    const count = perCompany.get(company) || 0;
    if (job.status !== 'open' || count >= MAX_PER_COMPANY) continue;
    perCompany.set(company, count + 1);
    jobs.push(job);
  }
  if (body.items.length < PAGE_SIZE) break;
}
const picked = jobs.slice(0, plan.maxJobs);
if (!picked.length) throw new Error(`${from}～${today} 没有拉到岗位，不覆盖旧清单`);

const UTM = `utm_source=github&utm_medium=joblist&utm_campaign=${plan.campaign}`;
const TYPE = { campus: '校招', intern: '实习' };
const esc = (text) => String(text ?? '').replace(/\|/g, '｜').replace(/\s+/g, ' ').trim();
const deadlineOf = (job) => {
  const d = job.deadline;
  if (!d) return '—';
  if (d.policy === 'dated' && d.deadline) return String(d.deadline).slice(0, 10);
  return { until_filled: '招满即止', long_term: '长期', rolling: '滚动' }[d.policy] ?? '—';
};
const row = (job) => {
  const link = `${SITE}/jobs/${job.id}.html?${UTM}&utm_content=${encodeURIComponent(job[plan.groupBy] || 'other')}`;
  const cells = [
    esc(job.brand || job.company), esc(job.title), esc((job.cities || []).slice(0, 3).join('、')) || '—',
    ...(direction ? [] : [TYPE[job.recruit_type] ?? '—']),
    job.posted_at ? beijingDate(new Date(job.posted_at)) : '—', deadlineOf(job), `[投递](${link})`,
  ];
  return `| ${cells.join(' | ')} |`;
};
const header = direction
  ? '| 公司 | 岗位 | 城市 | 发布日 | 截止 | 投递 |\n|---|---|---|---|---|---|'
  : '| 公司 | 岗位 | 城市 | 类型 | 发布日 | 截止 | 投递 |\n|---|---|---|---|---|---|---|';

// 按职类分组，数量多的排前面；前 8 类单列，其余并进「其他」
const groups = new Map();
for (const job of picked) {
  const key = job[plan.groupBy] || '其他';
  groups.set(key, [...(groups.get(key) || []), job]);
}
const ranked = [...groups.entries()].filter(([name]) => !name.startsWith('其他')).sort((a, b) => b[1].length - a[1].length);
const rest = [...[...groups.entries()].filter(([name]) => name.startsWith('其他')).flatMap(([, list]) => list), ...ranked.slice(8).flatMap(([, list]) => list)];
const sections = [...ranked.slice(0, 8), ...(rest.length ? [['其他', rest]] : [])];

// 同 GitHub 生成标题锚点的规则：转小写、去掉字母数字空格连字符以外的字符、空格换连字符
const anchor = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-');
const cta = `${SITE}/auto-apply.html?utm_source=github&utm_medium=readme_cta&utm_campaign=${plan.campaign}`;
const nav = `| 方向 | 校招 | 实习 |
|---|---|---|
${DIRECTIONS.map((d) => `| ${d.name} | ${TYPES.map((t) => (d === direction && t === type ? '**本页**' : `[${d.name}${t.name}](${ORG}/${repoOf(d, t)})`)).join(' | ')} |`).join('\n')}
| 全部方向 | [近 7 天新岗位汇总](${ORG}/${INDEX_REPO}) | |`;

const readme = `# ${plan.title}

最近 ${plan.windowDays} 天企业官网新发布的${plan.scope}，共 ${picked.length} 个，每天自动更新。

最近更新：${today}（北京时间）

> 一份简历批量投递这些岗位：[锦鲤求职 AI 自动网申](${cta})，AI 帮你在企业官网填表，登录、验证码和最终提交由你本人确认。

## 按方向看

${nav}

## 目录

${sections.map(([name, list]) => `- [${name}](#${anchor(name)})（${list.length}）`).join('\n')}

${sections.map(([name, list]) => `## ${name}

${header}
${list.map(row).join('\n')}
`).join('\n')}
## 说明

- 岗位来自企业官网和官方招聘系统公开发布的信息，只列在招岗位。投递以企业官网为准。
- 每天北京时间 9 点左右更新，超过 ${plan.windowDays} 天或已停招的岗位会移出。
- 岗位信息有误、需要下架，请提 Issue。
`;

await writeFile('README.md', readme);
await writeFile('jobs.json', `${JSON.stringify({ updated: today, from, jobs: picked.map(({ snippet, ...job }) => job) }, null, 2)}\n`);
console.log(`已生成 ${picked.length} 个岗位，${sections.length} 类`);
