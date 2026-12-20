"""Animated architecture diagram for the Moonlighter demo video (about 15 s).

Render: video/.venv/bin/manim -qh --fps 30 video/scenes/architecture.py Architecture
"""
from manim import (
    DOWN, LEFT, RIGHT, UP, ORIGIN,
    AnimationGroup, Arrow, ArcBetweenPoints, Create, DashedVMobject, Dot, FadeIn, FadeOut,
    GrowArrow, Indicate, LaggedStart, MoveAlongPath, RoundedRectangle, Scene, Text, VGroup,
    VMobject, Write, config, rate_functions,
)

config.background_color = "#14161f"

FONT = "Helvetica Neue"
INK = "#e8ecf4"
MUTED = "#8b95a8"
COLORS = {
    "sonar": "#f56565",
    "scout": "#4fd1c5",
    "queue": "#a0aec0",
    "fixer": "#f6ad55",
    "tirion": "#63b3ed",
    "verifier": "#b794f4",
    "pr": "#68d391",
    "human": "#fc8181",
    "reporter": "#68d391",
    "log": "#a0aec0",
}


def node(title: str, sub: str, color: str, pos, width: float = 1.85, sub_side=DOWN, label_scale: float = 0.34) -> VGroup:
    pos = (pos[0], pos[1], 0)
    box = RoundedRectangle(corner_radius=0.16, width=width, height=0.8, stroke_color=color, stroke_width=3,
                           fill_color=color, fill_opacity=0.13)
    label = Text(title, font=FONT, color=INK, weight="BOLD").scale(label_scale)
    group = VGroup(box, label)
    if sub:
        note = Text(sub, font=FONT, color=MUTED, line_spacing=0.8).scale(0.24)
        note.next_to(box, DOWN, buff=0.12)
        group.add(note)
    group.move_to(pos)
    box.move_to(pos)
    label.move_to(box.get_center())
    if sub:
        group[2].next_to(box, sub_side, buff=0.12)
    return group


def arrow(a: VGroup, b: VGroup, color: str = MUTED, label: str = "", side=UP) -> VGroup:
    ar = Arrow(a[0].get_critical_point(_dir(a, b)), b[0].get_critical_point(_dir(b, a)), buff=0.08,
               stroke_width=3, color=color, max_tip_length_to_length_ratio=0.12)
    group = VGroup(ar)
    if label:
        t = Text(label, font=FONT, color=MUTED).scale(0.26)
        t.next_to(ar, side, buff=0.06)
        group.add(t)
    return group


def _dir(a: VGroup, b: VGroup):
    d = b[0].get_center() - a[0].get_center()
    if abs(d[0]) >= abs(d[1]):
        return RIGHT if d[0] > 0 else LEFT
    return UP if d[1] > 0 else DOWN


class Architecture(Scene):
    def construct(self):
        title = Text("How Moonlighter works", font=FONT, color=INK, weight="BOLD").scale(0.6).to_edge(UP, buff=0.35)
        self.play(FadeIn(title, shift=DOWN * 0.2), run_time=0.6)

        y = 0.9
        xs = [-5.9, -3.5, -1.1, 1.3, 3.7, 6.05]
        sonar = node("SonarQube", "", COLORS["sonar"], (xs[0], y))
        scout = node("Scout", "ranks issues, skips hotspots\nand big refactors", COLORS["scout"], (xs[1], y))
        queue = node("SQLite queue", "jobs + checkpoints", COLORS["queue"], (xs[2], y), sub_side=UP)
        fixer = node("Fixer", "branch moonlighter/*", COLORS["fixer"], (xs[3], y))
        tirion = node("Tirion", "smallest fix · run as an Omega\nsubagent in a sandboxed env", COLORS["tirion"], (xs[3], y + 1.85))
        verifier = node("Verifier", "", COLORS["verifier"], (xs[4], y))
        pr = node("Open PR", "never main,\nnever merges", COLORS["pr"], (xs[5], y + 1.5), width=1.7)
        human = node("Needs human", "rejected twice", COLORS["human"], (xs[5], y - 1.5), width=1.7)
        reporter = node("Reporter", "", COLORS["reporter"], (xs[2], y - 1.85))
        report = node("MORNING_REPORT.md", "", COLORS["reporter"], (xs[3] + 0.25, y - 1.85), width=2.4, label_scale=0.29)
        log = node("runs/*.jsonl", "every action · heartbeat", COLORS["log"], (xs[1], y - 1.85))

        # 1. Scout pulls issues.
        self.play(FadeIn(sonar, shift=UP * 0.2), run_time=0.5)
        a1 = arrow(sonar, scout)
        self.play(FadeIn(scout, shift=UP * 0.2), GrowArrow(a1[0]), run_time=0.7)
        a2 = arrow(scout, queue)
        self.play(FadeIn(queue, shift=UP * 0.2), GrowArrow(a2[0]), run_time=0.7)

        # 2. Fixer delegates to Tirion through Omega.
        a3 = arrow(queue, fixer)
        self.play(FadeIn(fixer, shift=UP * 0.2), GrowArrow(a3[0]), run_time=0.7)
        to_tirion = Arrow(fixer[0].get_top() + LEFT * 0.35, tirion[0].get_bottom() + LEFT * 0.35, buff=0.06,
                          stroke_width=3, color=COLORS["tirion"])
        from_tirion = Arrow(tirion[0].get_bottom() + RIGHT * 0.35, fixer[0].get_top() + RIGHT * 0.35, buff=0.06,
                            stroke_width=3, color=COLORS["tirion"])
        tirion[2].next_to(tirion[0], LEFT, buff=0.15)
        self.play(FadeIn(tirion, shift=DOWN * 0.2), GrowArrow(to_tirion), GrowArrow(from_tirion), run_time=0.8)

        # 3. Verifier: tests + a fresh SonarQube scan of the branch.
        a4 = arrow(fixer, verifier)
        self.play(FadeIn(verifier, shift=UP * 0.2), GrowArrow(a4[0]), run_time=0.6)
        scan = ArcBetweenPoints(verifier[0].get_bottom(), sonar[0].get_bottom(), angle=-2.6, color=COLORS["verifier"],
                                stroke_width=2.5)
        scan_dashed = DashedVMobject(scan, num_dashes=70)
        scan_label = Text("tests, then a fresh SonarQube scan of the branch", font=FONT,
                          color=COLORS["verifier"]).scale(0.3)
        scan_label.move_to(scan.point_from_proportion(0.5) + DOWN * 0.28)
        self.play(Create(scan_dashed), FadeIn(scan_label), run_time=1.0)

        # 4. Outcomes.
        ok = Arrow(verifier[0].get_right(), pr[0].get_left(), buff=0.08, stroke_width=3, color=COLORS["pr"])
        ok_l = Text("verified", font=FONT, color=COLORS["pr"]).scale(0.25).next_to(ok.get_center(), UP + LEFT, buff=0.02)
        bad = Arrow(verifier[0].get_right(), human[0].get_left(), buff=0.08, stroke_width=3, color=COLORS["human"])
        retry = ArcBetweenPoints(verifier[0].get_top() + LEFT * 0.4, fixer[0].get_top() + RIGHT * 0.75 + UP * 0.0,
                                 angle=1.6, color=COLORS["fixer"], stroke_width=2.5)
        retry.add_tip(tip_length=0.15)
        retry_l = Text("rejected once:\nretry with reason", font=FONT, color=COLORS["fixer"], line_spacing=0.8).scale(0.25)
        retry_l.next_to(retry, UP, buff=0.08).shift(RIGHT * 0.25)
        self.play(GrowArrow(ok), FadeIn(ok_l), FadeIn(pr, shift=LEFT * 0.2), run_time=0.7)
        self.play(Create(retry), FadeIn(retry_l), GrowArrow(bad), FadeIn(human, shift=LEFT * 0.2), run_time=0.9)

        # 5. Reporter and the run log.
        a5 = arrow(queue, reporter)
        a6 = arrow(reporter, report)
        logline = DashedVMobject(Arrow(queue[0].get_bottom() + LEFT * 0.6, log[0].get_top() + RIGHT * 0.5, buff=0.08,
                                       stroke_width=2, color=MUTED), num_dashes=10)
        self.play(FadeIn(reporter, shift=UP * 0.2), GrowArrow(a5[0]), run_time=0.5)
        self.play(FadeIn(report, shift=LEFT * 0.2), GrowArrow(a6[0]), FadeIn(log), Create(logline), run_time=0.7)
        heart = Text("♥", font=FONT, color="#f56565").scale(0.45).next_to(log[0], LEFT, buff=0.15)
        self.play(FadeIn(heart), run_time=0.2)
        self.play(Indicate(heart, scale_factor=1.6, color="#f56565"), run_time=0.5)

        # 6. One job travels through the night shift.
        token = Dot(radius=0.11, color="#ffd166").move_to(scout[0].get_center())
        self.play(FadeIn(token, scale=0.5), run_time=0.2)
        path_points = [
            scout[0].get_center(), queue[0].get_center(), fixer[0].get_center(), tirion[0].get_center(),
            fixer[0].get_center(), verifier[0].get_center(), pr[0].get_center(),
        ]
        path = VMobject().set_points_as_corners(path_points)
        self.play(MoveAlongPath(token, path), run_time=2.6, rate_func=rate_functions.ease_in_out_sine)
        check = Text("✓", font=FONT, color=COLORS["pr"], weight="BOLD").scale(0.8).next_to(pr[0], UP, buff=0.12)
        self.play(FadeOut(token, scale=0.5), FadeIn(check, scale=1.5), Indicate(pr[0], color=COLORS["pr"], scale_factor=1.08), run_time=0.6)
        self.wait(1.2)
