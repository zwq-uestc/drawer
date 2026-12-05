import fs from 'node:fs';
import path from 'node:path';
import type { DrawerDatabase } from '../db/database';
import type { WorkspaceScanner } from './scanner';

function writeSampleFile(fullPath: string, content: string, daysAgo: number): void {
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
  const ts = new Date(Date.now() - daysAgo * 86400000);
  try {
    fs.utimesSync(fullPath, ts, ts);
  } catch {
    // ignore
  }
}

export async function seedSampleWorkspace(
  userDataDir: string,
  db: DrawerDatabase,
  scanner: WorkspaceScanner
): Promise<{ rootPath: string; drawerCount: number }> {
  const base = path.join(userDataDir, 'SampleWorkspace');
  fs.mkdirSync(base, { recursive: true });

  // 1. 网站开发项目（分散在 Projects、Documents、DesignAssets 三个不同位置）
  const webDir = path.join(base, 'Projects', 'website');
  writeSampleFile(
    path.join(webDir, 'package.json'),
    JSON.stringify({ name: 'company-portal-web', version: '1.2.0', description: '企业官网与产品展示前端项目（React + TypeScript）' }, null, 2),
    12
  );
  writeSampleFile(
    path.join(webDir, 'README.md'),
    '# 网站开发项目\n\n负责企业新版官网的需求分析、React 前端页面开发、响应式适配与上线交付。\n核心模块：首页视觉、产品中心、客户案例、在线预约表单。',
    10
  );
  const webDoc = path.join(base, 'Documents', '官网改版需求文档.md');
  writeSampleFile(
    webDoc,
    '# 网站开发项目 - 需求规格说明书\n\n1. 首页展示核心产品矩阵与客户案例\n2. 支持中英文切换与移动端自适应\n3. 表单提交对接企业微信通知',
    22
  );
  const webDesign = path.join(base, 'DesignAssets', '首页视觉设计说明.txt');
  writeSampleFile(
    webDesign,
    '网站开发项目首页设计规范：主色调 #18866A 搭配暖米白背景，头图使用 16:9 高清产品渲染图，对应设计稿 首页设计.fig。',
    18
  );

  // 2. 公司年度汇报（分散在 Work/Reports、Desktop、HistoryDocs）
  const reportMain = path.join(base, 'Work', 'Reports', '2026年度经营汇报提纲.md');
  writeSampleFile(
    reportMain,
    '# 公司年度汇报 2026\n\n- 全年营收同比增长 34%，核心产品续费率达到 92%\n- Q4 重点完成了 AI 自动化工作流上线\n- 明年重点规划：拓展华东区域标杆客户',
    30
  );
  const reportData = path.join(base, 'Desktop', '2026经营数据汇总.csv');
  writeSampleFile(
    reportData,
    '季度,营收(万元),新增客户,续费率\nQ1,420,18,90%\nQ2,510,24,91%\nQ3,585,29,92%\nQ4,690,35,93%\n',
    28
  );
  const reportNotes = path.join(base, 'HistoryDocs', '年度汇报评审会议记录.txt');
  writeSampleFile(
    reportNotes,
    '会议时间：2026年9月\n参会人：管理层与业务负责人\n决议：年度汇报重点突出 Q3/Q4 增长数据，并补充自动化工具降本增效成果。',
    35
  );

  // 3. AI 自动化工具（分散在 Code/automation 和 Downloads）
  const autoDir = path.join(base, 'Code', 'automation');
  writeSampleFile(
    path.join(autoDir, 'main.py'),
    '# AI 自动化工具主脚本\n# 自动解析每日工单并调用 DeepSeek / OpenAI 接口生成日报摘要\ndef run_pipeline():\n    print("Running AI automation workflow...")\n',
    45
  );
  writeSampleFile(
    path.join(autoDir, 'README.md'),
    '# AI 自动化工具\n\n用于批量处理周报汇总、发票归类与接口同步的 Python 自动化脚本集。',
    44
  );
  const autoApiDoc = path.join(base, 'Downloads', 'AI接口调用规范说明.md');
  writeSampleFile(
    autoApiDoc,
    '# API 接口文档\n\n兼容 OpenAI Chat Completions 与 Ollama 本地模型接口，支持流式输出与 Function Calling。',
    48
  );

  // 4. 客户合作方案（分散在 ClientDocs、Work/Quotes、Documents）
  const clientProposal = path.join(base, 'ClientDocs', '华东客户合作方案_v2.md');
  writeSampleFile(
    clientProposal,
    '# 客户合作方案（星辰科技）\n\n合作周期：12个月\n交付内容：定制化本地知识库部署、人员培训与季度巡检。\n总报价详见报价单。',
    62
  );
  const clientQuote = path.join(base, 'Work', 'Quotes', '客户报价单_2026_星辰科技.csv');
  writeSampleFile(
    clientQuote,
    '项目名称,数量,单价(元),小计(元),备注\n基础软件授权,1,68000,68000,含Windows客户端\n定制接口开发,1,32000,32000,对接企业内部ERP\n年度技术支持,1,18000,18000,7x12响应\n合计,,,118000,含税6%\n',
    60
  );
  const clientContract = path.join(base, 'Documents', '星辰科技合同草稿.txt');
  writeSampleFile(
    clientContract,
    '合作协议草稿：甲方 星辰科技有限公司，乙方 本公司。付款节点：签约支付 40%，初验支付 40%，终验支付 20%。',
    58
  );

  // 5. 额外放置一些「尚未归档」的散落工作文件，方便演示「全盘发现」与「梳理未归档工作」
  const unarchivedDir = path.join(base, 'Code', 'invoice-ocr-helper');
  writeSampleFile(
    path.join(unarchivedDir, 'pyproject.toml'),
    '[project]\nname = "invoice-ocr-helper"\nversion = "0.2.0"\ndescription = "批量识别 PDF 电子发票并导出财务台账"\n',
    5
  );
  writeSampleFile(
    path.join(unarchivedDir, 'README.md'),
    '# 发票 OCR 批量识别小工具\n\n读取本地发票文件夹，提取金额、税号、开票日期并导出 CSV。',
    4
  );
  writeSampleFile(
    path.join(base, 'Downloads', 'invoice-ocr-helper测试样本说明.txt'),
    '发票 OCR 批量识别测试说明：包含 15 张增值税电子普通发票样本，用于验证 invoice-ocr-helper 识别准确率。',
    3
  );
  writeSampleFile(
    path.join(base, 'Desktop', 'Q4市场推广预算草稿.csv'),
    '渠道,预算(元),负责人,备注\n内容投放,25000,林晓,Q4市场推广\n线下沙龙,18000,陈明,Q4市场推广活动\n',
    2
  );
  writeSampleFile(
    path.join(base, 'Documents', 'Q4市场推广复盘与规划.md'),
    '# Q4 市场推广规划\n\n结合 Q4 市场推广预算草稿，重点聚焦产品案例文章与行业线下交流会。',
    1
  );

  // Register root and scan
  const root = db.addRoot(base);
  await scanner.scanRoots(root.id);
  scanner.syncWatchers();

  // Seed the 4 sample drawers only if DB currently has no drawers
  if (db.listDrawers().length === 0) {
    db.createDrawer({
      name: '网站开发项目',
      category: '软件开发',
      description: '网站需求分析、前端开发、界面设计及交付材料。',
      summary: '企业新版官网从需求规格、首页视觉设计到 React 前端工程实现的完整档案，源码、文档与设计规范跨目录聚合在同一抽屉。',
      tags: ['React', '官网改版', '前端开发', '跨目录'],
      color: '#D69A43',
      dateLabel: '2026.10',
      items: [
        { filePath: webDir, displayName: '网站源码', itemType: 'folder', role: '项目源码目录' },
        { filePath: webDoc, displayName: '官网改版需求文档.md', itemType: 'file', role: '需求文档' },
        { filePath: webDesign, displayName: '首页视觉设计说明.txt', itemType: 'file', role: '设计规范' },
      ],
    });

    db.createDrawer({
      name: '公司年度汇报',
      category: '办公文档',
      description: '年度经营数据、汇报演示文稿及会议材料。',
      summary: '汇集 2026 年度经营汇报提纲、桌面经营数据表及历史评审会议纪要，便于快速复盘年度业绩与明年目标。',
      tags: ['年度总结', '经营数据', '汇报材料'],
      color: '#18866A',
      dateLabel: '2026.09',
      items: [
        { filePath: reportMain, displayName: '2026年度经营汇报提纲.md', itemType: 'file', role: '汇报提纲' },
        { filePath: reportData, displayName: '2026经营数据汇总.csv', itemType: 'file', role: '经营数据' },
        { filePath: reportNotes, displayName: '年度汇报评审会议记录.txt', itemType: 'file', role: '会议纪要' },
      ],
    });

    db.createDrawer({
      name: 'AI 自动化工具',
      category: '软件开发',
      description: '自动化脚本、接口文档和开发说明。',
      summary: '日常提效 Python 自动化工具与大模型接口调用规范，用于日报汇总与数据清洗。',
      tags: ['Python', 'AI Agent', '自动化'],
      color: '#5B7CFA',
      dateLabel: '2026.08',
      items: [
        { filePath: path.join(autoDir, 'main.py'), displayName: 'main.py', itemType: 'file', role: '核心脚本' },
        { filePath: autoApiDoc, displayName: 'AI接口调用规范说明.md', itemType: 'file', role: '接口文档' },
        { filePath: path.join(autoDir, 'README.md'), displayName: 'README.md', itemType: 'file', role: '开发说明' },
      ],
    });

    db.createDrawer({
      name: '客户合作方案',
      category: '商业项目',
      description: '客户合作提案、报价及合同相关文件。',
      summary: '星辰科技 12 个月合作提案、11.8 万元正式报价清单与分期付款合同草稿的完整商机档案。',
      tags: ['客户报价', '合作方案', '合同'],
      color: '#C86D51',
      dateLabel: '2026.07',
      items: [
        { filePath: clientProposal, displayName: '华东客户合作方案_v2.md', itemType: 'file', role: '合作方案' },
        { filePath: clientQuote, displayName: '客户报价单_2026_星辰科技.csv', itemType: 'file', role: '客户报价单' },
        { filePath: clientContract, displayName: '星辰科技合同草稿.txt', itemType: 'file', role: '合同草稿' },
      ],
    });
  }

  return { rootPath: base, drawerCount: db.listDrawers().length };
}
