/**
 * The help button of a chart title or of a fact, with its help text. The text opens on hover, on
 * focus and on a tap. It closes with Escape, with a press outside, when the focus leaves and
 * when the page scrolls. One help text shows at a time, and it never covers another help button.
 * @packageDocumentation
 */
import { useTranslator } from "@console/i18n";
import { Icon } from "@console/ui";
import type { JSX } from "preact";
import {
	useCallback,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "preact/hooks";

/** A rectangle in the coordinates of the window, in CSS pixels. */
export interface Box {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	readonly height: number;
}

/** Pixels between a help button and its help text, and between the text and another button. */
const TIP_GAP = 8;

/** Least pixels between a help text and the side of the window. */
const VIEW_EDGE = 8;

/** Tell if two rectangles share a point. */
function overlaps(a: Box, b: Box): boolean {
	return (
		a.left < b.left + b.width &&
		b.left < a.left + a.width &&
		a.top < b.top + b.height &&
		b.top < a.top + a.height
	);
}

/**
 * Give the place of a help text of size `tip` for the button `anchor`, in a window of size
 * `view`. `others` are the other help buttons. The text is centered on its button and stays
 * inside the sides of the window. It goes below the button. When it would cover another help
 * button there, or pass the end of the window, it goes above the button. When neither place is
 * free, it goes below the buttons that it would cover, or above them, so each help button
 * stays in reach. It never leaves the window: without a free place it covers what it must.
 */
export function placeTip(
	anchor: Box,
	tip: { readonly width: number; readonly height: number },
	view: { readonly width: number; readonly height: number },
	others: readonly Box[],
): { left: number; top: number } {
	const left = Math.max(
		VIEW_EDGE,
		Math.min(
			view.width - VIEW_EDGE - tip.width,
			anchor.left + anchor.width / 2 - tip.width / 2,
		),
	);
	/** The other help buttons that the text would cover at a vertical place. */
	const covered = (top: number) =>
		others.filter((other) => overlaps({ left, top, ...tip }, other));
	/** Tell if the text is inside the window at a vertical place. */
	const fits = (top: number) =>
		top >= VIEW_EDGE && top + tip.height <= view.height - VIEW_EDGE;
	const below = anchor.top + anchor.height + TIP_GAP;
	const above = anchor.top - TIP_GAP - tip.height;
	if (fits(below) && covered(below).length === 0) return { left, top: below };
	if (fits(above) && covered(above).length === 0) return { left, top: above };
	/**
	 * Move from a place past the buttons that the text covers there, down or up, to a place
	 * that covers none. Each step passes one button or more, so their count bounds the loop.
	 */
	const past = (start: number, down: boolean) => {
		let top = start;
		for (let step = 0; step <= others.length; step += 1) {
			const blocked = covered(top);
			if (blocked.length === 0) break;
			top = down
				? Math.max(...blocked.map((other) => other.top + other.height)) +
					TIP_GAP
				: Math.min(...blocked.map((other) => other.top)) - TIP_GAP - tip.height;
		}
		return top;
	};
	const lower = past(below, true);
	if (fits(lower)) return { left, top: lower };
	const upper = past(above, false);
	if (fits(upper)) return { left, top: upper };
	// No place is free. The text stays in the window, and Escape closes it.
	return {
		left,
		top: Math.max(
			VIEW_EDGE,
			Math.min(view.height - VIEW_EDGE - tip.height, lower),
		),
	};
}

/** Closes the help text that shows now. `null` when none shows. */
let closeShown: (() => void) | null = null;

/** Give the rectangle of an element in the window. */
function boxOf(element: Element): Box {
	const { left, top, width, height } = element.getBoundingClientRect();
	return { left, top, width, height };
}

/** Properties of a help button. */
interface HelpProps {
	/** What the text explains: the title of the chart or the name of the fact. */
	subject: string;
	/** The help text. It is plain text. */
	text: string;
}

/**
 * A help button and its help text. The button names its subject. While the text shows, it is
 * the description of the button, so a screen reader reads it after the name. A tap pins the
 * text: it then stays when the pointer leaves, until a second tap, Escape or a press outside.
 */
export function Help(props: HelpProps): JSX.Element {
	const translator = useTranslator();
	const id = useId();
	const [open, setOpen] = useState(false);
	const pinned = useRef(false);
	const wrap = useRef<HTMLSpanElement>(null);
	const button = useRef<HTMLButtonElement>(null);
	const tip = useRef<HTMLSpanElement>(null);
	const close = useCallback(() => {
		pinned.current = false;
		setOpen(false);
	}, []);
	const show = useCallback(() => {
		if (closeShown && closeShown !== close) closeShown();
		closeShown = close;
		setOpen(true);
	}, [close]);
	useEffect(
		() => () => {
			if (closeShown === close) closeShown = null;
		},
		[close],
	);
	useEffect(() => {
		if (!open) return;
		/** Close on Escape, wherever the focus is. */
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") close();
		};
		/** Close on a press outside the button and its text. */
		const onPress = (event: Event) => {
			if (!wrap.current?.contains(event.target as Node | null)) close();
		};
		document.addEventListener("keydown", onKey);
		document.addEventListener("pointerdown", onPress);
		// The text has a fixed place in the window, so it must not stay when the page moves.
		window.addEventListener("scroll", close, true);
		window.addEventListener("resize", close);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.removeEventListener("pointerdown", onPress);
			window.removeEventListener("scroll", close, true);
			window.removeEventListener("resize", close);
		};
	}, [open, close]);
	useLayoutEffect(() => {
		const text = tip.current;
		const anchor = button.current;
		if (!open || !text || !anchor) return;
		const others = Array.from(document.querySelectorAll(".vw-help"))
			.filter((other) => other !== anchor)
			.map(boxOf);
		const place = placeTip(
			boxOf(anchor),
			{ width: text.offsetWidth, height: text.offsetHeight },
			{ width: window.innerWidth, height: window.innerHeight },
			others,
		);
		// The style object, not a style attribute: the content policy of the console allows it.
		text.style.left = `${place.left}px`;
		text.style.top = `${place.top}px`;
	}, [open]);
	return (
		<span
			ref={wrap}
			class="vw-help-wrap"
			onPointerEnter={(event) => {
				if (event.pointerType === "mouse") show();
			}}
			onPointerLeave={(event) => {
				if (
					event.pointerType === "mouse" &&
					!pinned.current &&
					document.activeElement !== button.current
				)
					close();
			}}
		>
			<button
				ref={button}
				type="button"
				class="vw-help vw-focusable"
				aria-label={translator.t("measure.help", { subject: props.subject })}
				aria-expanded={open}
				aria-describedby={open ? id : undefined}
				onFocus={show}
				onBlur={close}
				onClick={() => {
					if (pinned.current) return close();
					pinned.current = true;
					show();
				}}
			>
				<Icon name="info" />
			</button>
			{open ? (
				<span ref={tip} id={id} role="tooltip" class="vw-help-tip">
					{props.text}
				</span>
			) : null}
		</span>
	);
}
