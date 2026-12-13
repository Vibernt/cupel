#!/usr/bin/env python3
"""Generate publication-quality vector PDF figures for Cupel Paper v2.

Every number is traced directly to persisted raw JSON/JSONL logs under
bench/results/ and verified against official logic-star-ai/swt-bench outputs.
"""

from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch, FancyArrowPatch
import numpy as np

OUT_DIR = Path(__file__).resolve().parent / "figures"
OUT_DIR.mkdir(parents=True, exist_ok=True)

C_INK = "#111827"
C_SLATE = "#475569"
C_MUTED = "#94A3B8"
C_COBALT = "#1E40AF"
C_CRIMSON = "#B91C1C"
C_TEAL = "#0F766E"
C_STONE = "#E2E8F0"
C_BG_LIGHT = "#F8FAFC"
C_BG_BLUE = "#EFF6FF"
C_BG_RED = "#FEF2F2"
C_BG_TEAL = "#F0FDFA"

plt.rcParams.update({
    "font.family": "sans-serif",
    "font.sans-serif": ["Helvetica", "DejaVu Sans", "Arial"],
    "axes.edgecolor": "#CBD5E1",
    "axes.linewidth": 0.8,
    "pdf.fonttype": 42,
    "ps.fonttype": 42,
})


def draw_box(ax, x, y, w, h, title, body, fc="#FFFFFF", ec=C_SLATE, title_color=C_INK, lw=1.0, title_size=8.5, body_size=7.3):
    box = FancyBboxPatch(
        (x, y), w, h,
        boxstyle="round,pad=0.012,rounding_size=0.018",
        facecolor=fc, edgecolor=ec, linewidth=lw, zorder=2
    )
    ax.add_patch(box)
    if body:
        ax.text(x + w / 2, y + h * 0.72, title, ha="center", va="center",
                fontsize=title_size, fontweight="bold", color=title_color, zorder=3)
        ax.text(x + w / 2, y + h * 0.30, body, ha="center", va="center",
                fontsize=body_size, color=C_SLATE, linespacing=1.22, zorder=3)
    else:
        ax.text(x + w / 2, y + h / 2, title, ha="center", va="center",
                fontsize=title_size, fontweight="bold", color=title_color, zorder=3)


def draw_arrow(ax, x1, y1, x2, y2, color=C_SLATE, rad=0.0, ls="-", label=None, lx=None, ly=None, lcolor=None):
    arr = FancyArrowPatch(
        (x1, y1), (x2, y2),
        arrowstyle="-|>,head_length=5,head_width=2.8",
        connectionstyle=f"arc3,rad={rad}",
        color=color, linewidth=1.1, linestyle=ls, zorder=4
    )
    ax.add_patch(arr)
    if label:
        ax.text(lx if lx is not None else (x1 + x2) / 2,
                ly if ly is not None else (y1 + y2) / 2,
                label, ha="center", va="center", fontsize=7.0,
                fontweight="bold", color=lcolor or color,
                bbox=dict(boxstyle="round,pad=0.14", fc="white", ec="none", alpha=0.95),
                zorder=5)


def make_fig1_architecture():
    fig, ax = plt.subplots(figsize=(9.2, 3.90))
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    draw_box(
        ax, 0.015, 0.64, 0.205, 0.30,
        "1. Scope & Coverage",
        "Git diff (base..head)\n7 runtimes: dynamic cov.\nor switched-build LCOV",
        fc=C_BG_LIGHT, ec=C_SLATE
    )
    draw_box(
        ax, 0.260, 0.64, 0.215, 0.30,
        "2. Stratified + Churn",
        "Round-robin (file x op)\nLocal git log fix-churn\nZero network / LLM calls",
        fc=C_BG_LIGHT, ec=C_SLATE
    )
    draw_box(
        ax, 0.515, 0.64, 0.220, 0.30,
        "3. SHA-256 ReuseBasis",
        ".cupel/cache.json\nEnv + covering tests +\nsources + lockfiles",
        fc=C_BG_BLUE, ec=C_COBALT, title_color=C_COBALT, lw=1.25
    )
    draw_box(
        ax, 0.775, 0.64, 0.210, 0.30,
        "4. Certifying Output",
        "StrictKill = K/(K+T+S+NC)\nCovKill = K/(K+T+S)\nWitness + <=1120c --agent",
        fc=C_BG_TEAL, ec=C_TEAL, title_color=C_TEAL, lw=1.25
    )

    draw_box(
        ax, 0.015, 0.15, 0.365, 0.31,
        "5. PR Gate & Coding-Agent Loop",
        "Critical-mutation regression rule: fail if killed -> surv/to/nc\nNon-destructive invariant: never deletes or edits user tests\nExact pointers: file:line:col:op | hint | covering tests",
        fc=C_BG_LIGHT, ec=C_INK, title_color=C_INK, lw=1.15
    )
    draw_box(
        ax, 0.438, 0.15, 0.365, 0.31,
        "Cache Miss: Covering-Tests-Only Execution",
        "Prior-catcher ordering + early-stop on first catch\nOutcome split: Killed (K) | Timeout (T) | Survived (S) | NoCov (NC)\nTimeouts never credited as assertion kills",
        fc=C_BG_RED, ec=C_CRIMSON, title_color=C_CRIMSON, lw=1.15
    )

    draw_arrow(ax, 0.224, 0.79, 0.256, 0.79)
    draw_arrow(ax, 0.479, 0.79, 0.511, 0.79)
    draw_arrow(ax, 0.739, 0.79, 0.771, 0.79, color=C_TEAL, label="Hit", lx=0.755, ly=0.855, lcolor=C_TEAL)

    draw_arrow(ax, 0.585, 0.635, 0.585, 0.468, color=C_CRIMSON, label="Miss", lx=0.550, ly=0.55, lcolor=C_CRIMSON)
    draw_arrow(ax, 0.670, 0.468, 0.670, 0.635, color=C_COBALT, ls="--", label="Store", lx=0.710, ly=0.55, lcolor=C_COBALT)

    ax.plot([0.880, 0.880, 0.197], [0.635, 0.085, 0.085], color=C_TEAL, linewidth=1.15, zorder=3)
    draw_arrow(ax, 0.197, 0.085, 0.197, 0.145, color=C_TEAL)
    ax.text(0.880, 0.31, "Witness &\n--agent", ha="center", va="center", fontsize=7.0,
            fontweight="bold", color=C_TEAL,
            bbox=dict(boxstyle="round,pad=0.16", fc="white", ec=C_TEAL, lw=0.6), zorder=5)

    draw_arrow(ax, 0.118, 0.468, 0.118, 0.635, color=C_SLATE, ls=":",
               label="PR / agent test edit", lx=0.195, ly=0.55, lcolor=C_SLATE)

    ax.text(0.50, 0.015,
            "Pure deterministic core (cupel-spec/1): zero npm dependencies, zero telemetry, zero LLM or network calls",
            ha="center", va="bottom", fontsize=7.6, style="italic", color=C_SLATE)

    fig.tight_layout(pad=0.2)
    fig.savefig(OUT_DIR / "fig1_architecture.pdf", format="pdf", bbox_inches="tight")
    plt.close(fig)


def make_fig2_oss_timeout_inflation():
    # Exact raw values from bench/results/state-of-ai-tests-v0.9.2/SUMMARY.json
    # 10 covered repositories sorted by CoveredKill = K/(K+T+S)
    repos = [
        ("fastify/fast-json-stringify", 157, 3, 24, "JS"),
        ("pallets/itsdangerous",        158, 0, 28, "Py"),
        ("punkpeye/fastmcp*",            88, 0, 19, "TS"),
        ("pallets/click",               129, 0, 28, "Py"),
        ("54yyyu/zotero-mcp",           140, 0, 32, "Py"),
        ("encode/httpx",                 69, 0, 21, "Py"),
        ("jd/tenacity",                 136, 17, 25, "Py"),
        ("ai/nanoid",                    75, 32, 17, "JS"),
        ("immerjs/immer",                72, 1, 51, "TS"),
        ("567-labs/instructor",          11, 0, 20, "Py"),
    ]

    names = [f"{r[0]} ({r[4]}, n={r[1]+r[2]+r[3]})" for r in repos]
    killed_pct = np.array([100.0 * r[1] / (r[1] + r[2] + r[3]) for r in repos])
    to_pct     = np.array([100.0 * r[2] / (r[1] + r[2] + r[3]) for r in repos])
    surv_pct   = np.array([100.0 * r[3] / (r[1] + r[2] + r[3]) for r in repos])

    y = np.arange(len(repos))[::-1]
    fig, ax = plt.subplots(figsize=(8.6, 4.4))

    ax.barh(y, killed_pct, height=0.64, color=C_COBALT, edgecolor="white", linewidth=0.6,
            label="Strictly killed by assertion (CoveredKill)")
    ax.barh(y, to_pct, left=killed_pct, height=0.64, color=C_CRIMSON, hatch="///",
            edgecolor="white", linewidth=0.6,
            label="Timeout (unproven; inflates naive score)")
    ax.barh(y, surv_pct, left=killed_pct + to_pct, height=0.64, color=C_STONE,
            edgecolor="#CBD5E1", linewidth=0.6, label="Survived (missed fault)")

    # Consistent 1-decimal standard rounding matching Table 2 (e.g., 158/186 = 84.95% -> 85.0%)
    for yi, kp, tp in zip(y, killed_pct, to_pct):
        lbl = f"{kp + 1e-9:.1f}%"
        ax.text(2.2, yi, lbl, va="center", ha="left",
                fontsize=7.6, fontweight="bold", color="white")
        if tp >= 1.0:
            ax.text(101.4, yi, f"+{tp:.2f} pp timeout", va="center", ha="left",
                    fontsize=7.6, fontweight="bold", color=C_CRIMSON)
        elif tp > 0:
            ax.text(101.4, yi, f"+{tp:.2f} pp", va="center", ha="left",
                    fontsize=7.4, color=C_CRIMSON)

    ax.axvline(76.50, color=C_INK, linestyle="--", linewidth=0.95, alpha=0.8, zorder=4)
    ax.text(76.50, len(repos) - 0.30, "Weighted mean: 76.50% strict (80.41% naive; +3.92 pp)",
            ha="center", va="bottom", fontsize=7.5, color=C_INK, fontweight="bold")

    ax.set_yticks(y)
    ax.set_yticklabels(names, fontsize=8.0, color=C_INK)
    ax.set_xlim(0, 124)
    ax.set_xticks([0, 20, 40, 60, 80, 100])
    ax.set_xticklabels(["0%", "20%", "40%", "60%", "80%", "100%"], fontsize=8.0, color=C_SLATE)
    ax.set_xlabel("Share of covered mutants (n = 1,353 across 10 covered repos)", fontsize=8.4, color=C_INK)
    ax.spines["top"].set_visible(False)
    ax.spines["right"].set_visible(False)
    ax.grid(axis="x", linestyle=":", alpha=0.45, color=C_MUTED)
    ax.set_axisbelow(True)

    ax.legend(loc="lower center", bbox_to_anchor=(0.45, -0.25), ncol=3, frameon=False, fontsize=7.6)

    fig.text(
        0.01, -0.05,
        "*punkpeye/fastmcp triggered the sampled PR guard gate (exit 1) despite 2,208 green tests (see Section 4.3 caveat). "
        "11th repo (czlonkowski/n8n-mcp, 7,713 tests) recorded 0% cov. (collector caveat).",
        fontsize=6.9, color=C_SLATE, style="italic"
    )

    fig.tight_layout(pad=0.4)
    fig.savefig(OUT_DIR / "fig2_oss_timeout_inflation.pdf", format="pdf", bbox_inches="tight")
    plt.close(fig)


def make_fig3_swt_causal_arc():
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(9.4, 4.15), gridspec_kw={"width_ratios": [1.02, 1.32]})

    # --- Panel (a): Exact 54 Matched Pairs Measured in Both Arms (2,866 mutants/arm) ---
    tiers = ["Haiku 5.5\n(18 pairs)", "Sonnet 5.5\n(15 pairs)", "Opus 5.5\n(21 pairs)", "All Matched\n(54 pairs)"]
    ctrl_sk = [52.74, 54.58, 65.88, 58.48]
    cupel_sk = [61.50, 54.58, 65.79, 61.34]
    x = np.arange(len(tiers))
    w = 0.34

    ax1.bar(x - w / 2, ctrl_sk, width=w, color=C_STONE, edgecolor=C_SLATE, linewidth=0.7,
            label="Control (bare agent)")
    ax1.bar(x + w / 2, cupel_sk, width=w, color=C_COBALT, edgecolor="white", linewidth=0.6,
            hatch="///", label="+Cupel (--agent)")

    for i, (c, t) in enumerate(zip(ctrl_sk, cupel_sk)):
        ax1.text(x[i] - w / 2, c + 1.2, f"{c:.1f}%", ha="center", va="bottom", fontsize=7.0, color=C_SLATE)
        ax1.text(x[i] + w / 2, t + 1.2, f"{t:.1f}%", ha="center", va="bottom", fontsize=7.1,
                 fontweight="bold", color=C_COBALT)
        delta = t - c
        d_col = C_TEAL if delta > 0.05 else (C_CRIMSON if delta < -0.05 else C_SLATE)
        ax1.text(x[i], max(c, t) + 6.4, f"{delta:+.2f} pp", ha="center", va="bottom",
                 fontsize=6.9, fontweight="bold", color=d_col)

    ax1.set_ylim(0, 92)
    ax1.set_xticks(x)
    ax1.set_xticklabels(tiers, fontsize=7.6, color=C_INK)
    ax1.set_ylabel("Matched StrictKill = K/(K+T+S+NC) (%)", fontsize=8.0, color=C_INK)
    ax1.set_title("(a) 3-Tier Matched Pairs (54 pairs, 2,866 mut.)", fontsize=8.6, fontweight="bold", color=C_INK, pad=8)
    ax1.spines["top"].set_visible(False)
    ax1.spines["right"].set_visible(False)
    ax1.grid(axis="y", linestyle=":", alpha=0.45, color=C_MUTED)
    ax1.set_axisbelow(True)
    ax1.legend(loc="lower right", frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=6.9)

    ax1.text(0.03, 0.96,
             "Matched 54: +2.86 pp StrictKill (+1.81 pp CovKill; ~65% via cov.)\nBoth-F2P sign test: 11-1-39 (p = 0.00635)",
             transform=ax1.transAxes, va="top", ha="left", fontsize=6.4, color=C_INK,
             bbox=dict(boxstyle="round,pad=0.25", fc=C_BG_LIGHT, ec="#CBD5E1", lw=0.7))

    # --- Panel (b): Official Docker Evaluation ---
    groups = [
        "Lite Control\n(N=276, host)",
        "Lite +Cupel\n(N=276, >=37% ok)",
        "Verified +Cupel*\n(N=433, 93.1% mut)",
    ]
    s_vals = [82.97, 81.52, 88.22]
    d_vals = [80.29, 79.77, 78.80]
    xg = np.arange(len(groups))
    wg = 0.30

    ax2.bar(xg - wg / 2, s_vals, width=wg, color=C_COBALT, edgecolor="white", linewidth=0.6,
            label="Official Success Rate (S)")
    ax2.bar(xg + wg / 2, d_vals, width=wg, color=C_TEAL, edgecolor="white", linewidth=0.6,
            hatch="\\\\\\", label="Coverage Delta (Δall)")

    for i, (sv, dv) in enumerate(zip(s_vals, d_vals)):
        ax2.text(xg[i] - wg / 2, sv + 1.3, f"{sv:.2f}%", ha="center", va="bottom",
                 fontsize=7.3, fontweight="bold", color=C_COBALT)
        ax2.text(xg[i] + wg / 2, dv + 1.3, f"{dv:.2f}%", ha="center", va="bottom",
                 fontsize=7.3, fontweight="bold", color=C_TEAL)

    # Local official Gold coverage deltas
    ax2.axhline(71.97, color=C_SLATE, linestyle="--", linewidth=0.95, alpha=0.85, zorder=3)
    ax2.axhline(65.29, color=C_CRIMSON, linestyle=":", linewidth=1.05, alpha=0.9, zorder=3)

    ax2.text(2.43, 73.2, "Gold Lite Δall\n71.97%", fontsize=6.8, fontweight="bold", color=C_SLATE,
             ha="left", va="center",
             bbox=dict(boxstyle="round,pad=0.18", fc="white", ec=C_SLATE, lw=0.6, alpha=0.96), zorder=5)
    ax2.text(2.43, 62.5, "Gold Verified Δall\n65.29%", fontsize=6.8, fontweight="bold", color=C_CRIMSON,
             ha="left", va="center",
             bbox=dict(boxstyle="round,pad=0.18", fc="white", ec=C_CRIMSON, lw=0.6, alpha=0.96), zorder=5)

    ax2.set_xlim(-0.55, 3.18)
    ax2.set_ylim(0, 110)
    ax2.set_xticks(xg)
    ax2.set_xticklabels(groups, fontsize=7.4, color=C_INK)
    ax2.set_ylabel("Official src.report Score (%)", fontsize=8.3, color=C_INK)
    ax2.set_title("(b) Official Docker SWT-bench (Opus 5.5)", fontsize=8.6, fontweight="bold", color=C_INK, pad=8)
    ax2.spines["top"].set_visible(False)
    ax2.spines["right"].set_visible(False)
    ax2.grid(axis="y", linestyle=":", alpha=0.45, color=C_MUTED)
    ax2.set_axisbelow(True)
    ax2.legend(loc="lower right", frameon=True, facecolor="white", edgecolor="#CBD5E1", fontsize=6.9)

    ax2.text(0.03, 0.96,
             "Lite paired McNemar p = 0.6358 (42.4% traces hit host-env errors)\n*Verified is single-arm (no paired control); W = 100%, 382/433",
             transform=ax2.transAxes, va="top", ha="left", fontsize=6.3, color=C_INK,
             bbox=dict(boxstyle="round,pad=0.25", fc=C_BG_LIGHT, ec="#CBD5E1", lw=0.7))

    fig.tight_layout(pad=0.6)
    fig.savefig(OUT_DIR / "fig3_swt_causal_arc.pdf", format="pdf", bbox_inches="tight")
    plt.close(fig)


if __name__ == "__main__":
    make_fig1_architecture()
    make_fig2_oss_timeout_inflation()
    make_fig3_swt_causal_arc()
    print("Regenerated 3 audit-verified vector PDF figures in", OUT_DIR)
