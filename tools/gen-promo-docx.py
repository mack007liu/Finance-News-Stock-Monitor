# -*- coding: utf-8 -*-
"""Generate 推广软文 Word doc with embedded images."""
from __future__ import annotations

import os
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
OUT = ROOT / "docs" / "推广软文-纪律执行器.docx"

IMG = {
    "S01": ASSETS / "discipline-promo-poster.png",
    "S01b": ASSETS / "discipline-promo-poster-qr.png",
    "S01c": ASSETS / "discipline-promo-poster-pay.png",
    "S02": ASSETS / "promo-workbench-us.png",
    "S03": ASSETS / "promo-plan-form.png",
    "S04": ASSETS / "promo-gate-block.png",
    "S05": ASSETS / "promo-workbench-cn.png",
    "S06": ASSETS / "promo-monitor-core.png",
    "S07": ASSETS / "promo-dca-notify.png",
    "S08": ASSETS / "promo-monitor-core.png",  # 含导入导出按钮区域
    "S10": ASSETS / "pay-wechat-mack.png",
    "install": ASSETS / "install-qr-gitee-dist.png",
    "group": ASSETS / "wechat-group-qr.png",
    "icon": ROOT / "icon128.png",
}


def set_run_font(run, size=11, bold=False, color=None):
    run.font.size = Pt(size)
    run.font.bold = bold
    run.font.name = "Microsoft YaHei"
    run._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    if color is not None:
        run.font.color.rgb = color


def add_title(doc, text, size=18):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(text)
    set_run_font(r, size=size, bold=True, color=RGBColor(0x0F, 0x17, 0x2A))
    return p


def add_h(doc, text, size=14):
    p = doc.add_paragraph()
    r = p.add_run(text)
    set_run_font(r, size=size, bold=True, color=RGBColor(0x0F, 0x76, 0x6E))
    p.paragraph_format.space_before = Pt(14)
    p.paragraph_format.space_after = Pt(6)
    return p


def add_p(doc, text, size=11):
    p = doc.add_paragraph()
    r = p.add_run(text)
    set_run_font(r, size=size)
    p.paragraph_format.space_after = Pt(6)
    p.paragraph_format.line_spacing = 1.35
    return p


def add_caption(doc, text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(text)
    set_run_font(r, size=9, color=RGBColor(0x64, 0x74, 0x8B))
    p.paragraph_format.space_after = Pt(10)
    return p


def add_img(doc, key, width_cm=14.5, caption=None):
    path = IMG.get(key)
    if not path or not path.exists():
        add_p(doc, f"【缺图：{key} → {path}】")
        return False
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run()
    run.add_picture(str(path), width=Cm(width_cm))
    if caption:
        add_caption(doc, caption)
    return True


def add_hr_note(doc, text):
    p = doc.add_paragraph()
    r = p.add_run(text)
    set_run_font(r, size=9, color=RGBColor(0x94, 0xA3, 0xB8))
    return p


def main():
    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc = Document()
    section = doc.sections[0]
    section.top_margin = Cm(1.8)
    section.bottom_margin = Cm(1.8)
    section.left_margin = Cm(2.0)
    section.right_margin = Cm(2.0)

    # Cover
    if IMG["icon"].exists():
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run().add_picture(str(IMG["icon"]), width=Cm(2.2))
    add_title(doc, "纪律执行器 · 推广软文（含图）", 20)
    add_p(doc, "用途：雪球 / 微信群 / 朋友圈 / 短视频口播。先场景后工具；不荐股、不承诺收益。")
    add_p(doc, "声明：本地纪律与提醒工具，非券商、不同步账户、不构成投资建议。盈亏自负。")
    add_hr_note(doc, "插图含：仓库海报/收款码 + 工作台示意截图（示意界面，发稿前可用实机截图替换）。")

    add_h(doc, "固定链接")
    add_p(doc, "国内安装 dist：https://gitee.com/mackliu007/Discipline-enforcers-US-stocks-CN-ETFs/tree/master/dist")
    add_p(doc, "付款页：https://gitee.com/mackliu007/Discipline-enforcers-US-stocks-CN-ETFs/blob/master/pay.md")
    add_p(doc, "讨论 Issues：https://gitee.com/mackliu007/Discipline-enforcers-US-stocks-CN-ETFs/issues")

    add_h(doc, "截图素材一览")
    add_img(doc, "S01", 12, "S01 推广海报 discipline-promo-poster.png")
    add_img(doc, "S01b", 12, "S01b 带安装码海报 discipline-promo-poster-qr.png")
    add_img(doc, "S02", 14, "S02 工作台·美股（示意）")
    add_img(doc, "S05", 14, "S05 工作台·沪深（示意）")
    add_img(doc, "S03", 12, "S03 交易计划表单（示意）")
    add_img(doc, "S04", 12, "S04 门禁拦截 / 强制突破（示意）")
    add_img(doc, "S06", 12, "S06 监控·长期核心 + 导入导出（示意）")
    add_img(doc, "S07", 11, "S07 定投提醒通知（示意）")
    add_img(doc, "S10", 7, "S10 微信收款码 pay-wechat-mack.png")
    add_img(doc, "install", 6, "Gitee dist 安装二维码")
    add_img(doc, "group", 6, "微信群二维码（约 7 天有效，过期请换）")

    # Article A
    doc.add_page_break()
    add_h(doc, "A. 雪球长文 · 门禁篇（主推）", 16)
    add_p(doc, "标题备选：① 我把「想买」改成「先过门禁」之后，少做了几次后悔单 ② 管住手这件事，靠意志力不如靠流程 ③ 交易前多卡 30 秒，比事后复盘有用得多")

    add_img(doc, "S01", 13, "【贴图 A-1】推广海报")
    add_p(doc, "盘中最危险的不是「看不懂」，而是「看得懂却还是点下去」。")
    add_p(doc, "典型场面你一定经历过：计划里写着等回调，结果指数一拉，手指比脑子快；刚割完又想马上扳回来；晚上刷到一条消息，第二天集合竞价就追进去。")
    add_p(doc, "我后来承认一件事：知识不够用时，缺的往往是约束，不是再多一个指标。")
    add_p(doc, "于是我给自己定了死规矩：")
    add_p(doc, "1. 先写计划——标的、方向意图、为什么动，不写清楚就不落账。")
    add_img(doc, "S03", 12, "【贴图 A-2】交易计划页")
    add_p(doc, "2. 预检门禁——冷静秒数、仓位/情绪阈值；critical 风险默认拦一下。")
    add_img(doc, "S04", 12, "【贴图 A-3】门禁拦截 / 强制突破告警")
    add_p(doc, "3. 再落账——本地记一笔，方便复盘；不是接券商下单。")
    add_img(doc, "S02", 14, "【贴图 A-4】工作台全景（美股）")
    add_p(doc, "这三步看起来土，但土招才稳。冲动单会在第二步被挡住，或者至少被「强制突破」记进复盘——你没法假装没发生过。")
    add_p(doc, "我还把美股和沪深 ETF 拆开管。时段、规则、货币本来就不一样，混在一个列表里「看起来像同一套」，长期一定乱。")
    add_img(doc, "S05", 14, "【贴图 A-5】沪深市场界面（与上图对比）")
    add_p(doc, "价格监控我只当辅助：长期定投核心仓，下跌到阈值发的是「定投提醒」，不是止损恐吓；主动仓才用相对成本的涨跌告警。")
    add_img(doc, "S06", 12, "【贴图 A-6】监控·长期核心（可选）")
    add_p(doc, "工具层面，我用的是自己做的 Chrome 扩展「纪律执行器」——本地工作台，Free 能跑通计划→门禁→落账。需要自定义规则和更长复盘再考虑 Pro。国内可从 Gitee dist 装；能开商店的用 Chrome Web Store。")
    add_p(doc, "不做荐股，不带单。如果你也烦「知道却做不到」，可以把流程先搬到纸上；觉得麻烦再上工具。")
    add_p(doc, "声明：本地纪律与提醒工具，非券商、不同步账户、不构成投资建议。盈亏自负。")
    add_p(doc, "评论区置顶：扩展名「纪律执行器」｜国内安装见 Gitee dist｜付款可选 Pro 见 pay.md｜不荐股。")

    # Article B
    doc.add_page_break()
    add_h(doc, "B. 雪球长文 · ETF 定投提醒篇", 16)
    add_p(doc, "标题：ETF 定投：下跌提醒我改成「该加一笔」，而不是「要止损」")
    add_img(doc, "S06", 13, "【贴图 B-1】监控列表·长期核心 + 下跌约 3%")
    add_p(doc, "定投最怕两件事：涨的时候忍不住加杠杆式追；跌的时候把「计划内加仓」听成「止损离场」。话术差一个词，行为就完全反了。")
    add_p(doc, "我给长期/定投核心仓单独设了模式：跌到阈值 → 推送定投提醒（一天最多一次），文案偏「计划内定额、非自动下单」。主动交易仓才用成本涨跌穿越那套「该警惕」的语气。")
    add_img(doc, "S07", 12, "【贴图 B-2】系统通知「定投提醒」")
    add_p(doc, "阈值上，核心仓我把下跌默认调到大约 3%（主动仓仍可 5%）。不是玄学，是让「普通回调」有机会喊你一眼，又不会天天吵死。")
    add_img(doc, "S06", 12, "【贴图 B-3】勾选长期/定投核心仓 + 阈值")
    add_p(doc, "监控列表支持按市场批量导入导出，计划和监控可以一起备份——换电脑或换浏览器时少踩坑。")
    add_img(doc, "S08", 12, "【贴图 B-4】导出计划+监控 / 导入按钮")
    add_p(doc, "工具仍是「纪律执行器」。它不管你买哪只宽基，只帮你：别把定投听成止损，别把冲动听成机会。")
    add_img(doc, "S02", 13, "【贴图 B-5】工作台全景（可选收尾）")
    add_p(doc, "声明同上。链接同 A 文评论区。")

    # Article C
    doc.add_page_break()
    add_h(doc, "C. 雪球长文 · 双市场篇", 16)
    add_p(doc, "标题：美股和沪深 ETF，别混在一套规则里「假装通用」")
    add_img(doc, "S02", 13, "【贴图 C-1】美股工作台")
    add_p(doc, "同一套冷静规则、同一份仓位上限、同一张监控表——看起来省事，用三个月就会糊。")
    add_p(doc, "美股有盘前盘后和 PDT 一类约束映射；沪深有 T+1、交易时段、ETF 代码习惯。货币符号都不一样。我坚持：顶栏切换市场后，计划、持仓、规则、告警看起来就不该像同一套。")
    add_img(doc, "S05", 13, "【贴图 C-2】沪深工作台（与上图对比）")
    add_p(doc, "纪律执行器就是按这个拆的。切换「美股 / 沪深」后，模块跟着变；导入导出也按当前市场隔离，避免把 VOO 和 510300 揉进一份糊涂账。")
    add_img(doc, "S08", 12, "【贴图 C-3】导入导出（按当前市场）")
    add_p(doc, "如果你两边都做，优先把「分市场」做成习惯，再谈优化阈值。声明 + 链接同前。")

    # Article D
    doc.add_page_break()
    add_h(doc, "D. 微信群 / 朋友圈", 16)
    add_h(doc, "版本 1 · 朋友圈", 12)
    add_img(doc, "S01", 11, "【贴图 D1-1】海报")
    add_img(doc, "S04", 10, "【贴图 D1-2】门禁截图（可选）")
    add_p(doc, "最近在用一个本地「纪律本」：想交易先写计划，过门禁再落账。不是荐股软件，是给手贱加的闸。美股 / 沪深 ETF 分开管；定投核心仓下跌是「定投提醒」不是吓你止损。国内安装：Gitee dist。不构成投资建议。")

    add_h(doc, "版本 2 · 群公告", 12)
    add_img(doc, "S02", 12, "【贴图 D2-1】工作台")
    add_img(doc, "S01b", 11, "【贴图 D2-2】带安装码海报")
    add_img(doc, "install", 5.5, "安装二维码（Gitee dist）")
    add_p(doc, "【工具分享 · 非荐股】纪律执行器：Chrome 扩展，本地计划→门禁→落账 + 股价/ETF 提醒。Free 可用；Pro 自助付款页开通（备注邮箱收激活码）。群里交流用法；不催费、不带单。")

    add_h(doc, "版本 3 · 付费轻转化", 12)
    add_img(doc, "S01c", 11, "【贴图 D3-1】收款海报")
    add_img(doc, "S10", 6, "微信收款码")
    add_p(doc, "有人问 Pro 怎么开：打开付款页扫码，备注邮箱，激活码发邮件，扩展里粘贴即可。月付试水温 / 年付含规则共创。买的是约束力和复盘镜子，不是行情席位。")

    # F
    doc.add_page_break()
    add_h(doc, "F. 短视频口播（30 秒）· 镜号画面", 16)
    add_p(doc, "（0–5s）交易亏钱，很多时候不是策略太差，是手太快。")
    add_img(doc, "S02", 12, "【镜 F-1】工作台")
    add_p(doc, "（5–15s）我给自己加了三道闸：先写计划，再过门禁，最后才落账。")
    add_img(doc, "S03", 10, "【镜 F-2a】计划")
    add_img(doc, "S04", 10, "【镜 F-2b】门禁")
    add_p(doc, "（15–25s）定投仓下跌，提醒我的是「可以按计划加一笔」，不是吓我止损。")
    add_img(doc, "S07", 11, "【镜 F-3】定投提醒")
    add_p(doc, "（25–30s）工具叫纪律执行器，本地用，不荐股。链接在主页/评论。")
    add_img(doc, "S01", 11, "【镜 F-4】海报收尾")

    add_h(doc, "短评（评论区）", 14)
    add_p(doc, "1 · 管住手：靠意志力很难持久，我改成流程：没计划不落账，critical 先拦一下。（可附图 S04）")
    add_p(doc, "2 · 定投回撤：核心仓提醒写成「定投提醒」，阈值大概 3%。（可附图 S07）")
    add_p(doc, "3 · 盯盘累：只盯少数几只 + 阈值提醒。（可附图 S06）")
    add_p(doc, "4 · 付费指标：更愿意把钱花在约束自己，而不是多一个信号。")

    add_h(doc, "发前避雷")
    add_p(doc, "不写收益率/跟单/荐股；国内给 Gitee；说明本地记账≠券商下单；示意截图若与实机不一致，发稿前替换为实机脱敏图。")

    doc.save(str(OUT))
    print("OK:", OUT)
    print("Size KB:", round(OUT.stat().st_size / 1024, 1))
    missing = [k for k, p in IMG.items() if not p.exists()]
    if missing:
        print("Missing:", ", ".join(missing))


if __name__ == "__main__":
    main()
