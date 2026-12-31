/**
 * The action menu of a list row. A row with more than one action shows one button, and the
 * actions open below it, so a list keeps one shape for each count of actions.
 * @packageDocumentation
 */
import { Button, Icon, screenTitle } from "@console/ui";
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

/** One action of a row menu. */
export interface MenuAction {
	/** Id of the action, different from each other action of the menu. */
	id: string;
	/** Text of the action. It names the action and its target. */
	label: string;
	/** True for an action that stops access or deletes data. */
	danger?: boolean;
	/** Run the action, or open its confirmation. */
	run(): void;
}

/** Properties of a row menu. */
interface RowMenuProps {
	/** Accessible name of the button and of the menu. It names the row. */
	label: string;
	/** The actions, in order. The menu keeps the actions that it got when it opened. */
	actions: readonly MenuAction[];
	/**
	 * The facts that the actions depend on: the owner revision and the state of the row. An open
	 * menu closes when they change, so no action runs on facts that the owner did not read.
	 */
	facts: string;
	/** True while no action can run. The button then stays in the focus order and opens nothing. */
	blocked?: boolean;
}

/** What an open menu holds from the render that opened it. */
interface Held {
	/** The actions that the owner reads. Each one keeps the revision of that render. */
	actions: readonly MenuAction[];
	/** The facts of that render. */
	facts: string;
}

/** Pixels between a menu and its button. */
const MENU_GAP = 4;

/** Least pixels between a menu and an edge of the window. */
const MENU_EDGE = 8;

/** Controls that keep their own click after a press that closed a menu. */
const OWN_CLICK = "a,button,input,select,textarea,summary,label";

/**
 * Give the place of a menu in the window, in CSS pixels. The menu opens below its button with
 * the two right edges in one line. It opens above the button when only that side has room. It
 * never leaves the window while the window is larger than the menu.
 */
export function placeMenu(
	button: { top: number; bottom: number; right: number },
	menu: { width: number; height: number },
	view: { width: number; height: number },
): { top: number; left: number } {
	const below = button.bottom + MENU_GAP;
	const above = button.top - MENU_GAP - menu.height;
	const last = view.height - MENU_EDGE - menu.height;
	const top =
		below <= last
			? below
			: above >= MENU_EDGE
				? above
				: Math.max(MENU_EDGE, Math.min(below, last));
	const left = Math.max(
		MENU_EDGE,
		Math.min(button.right - menu.width, view.width - MENU_EDGE - menu.width),
	);
	return { top, left };
}

/** Keep an event of the menu away from the row around it, which opens for a click or a key. */
function keep(event: Event): void {
	event.stopPropagation();
}

/**
 * The menu of a row. The button opens it, and the first action then has the focus. The arrow
 * keys, Home and End move between the actions. Escape, Tab, a press outside the menu and the
 * selection of an action close it. An open menu keeps the actions of the moment when it opened,
 * and it closes when `facts` changes. After each close but Tab and a press outside, the button
 * has the focus, so a confirmation that the action opens returns the focus to the button. No
 * pointer, click or key event of the menu or of its button arrives at the row. When the row
 * leaves while the focus is in the menu, the title of the screen gets the focus.
 */
export function RowMenu(props: RowMenuProps): JSX.Element {
	const [held, setHeld] = useState<Held | null>(null);
	const wrap = useRef<HTMLSpanElement>(null);
	const menu = useRef<HTMLDivElement>(null);
	const shown = held !== null && !props.blocked;
	/** Give the action buttons of the open menu, in order. */
	const items = () =>
		Array.from(
			wrap.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [],
		);
	/** Close the menu. The button gets the focus when the menu had it, or when no element has it. */
	const close = () => {
		setHeld(null);
		const active = document.activeElement;
		if (
			active === null ||
			active === document.body ||
			wrap.current?.contains(active)
		)
			wrap.current?.querySelector("button")?.focus();
	};
	useEffect(() => {
		if (!shown) return;
		items()[0]?.focus();
		/**
		 * Close the menu for a press outside it. The click of that press only closes the menu: it
		 * does not open a row. A control keeps its click.
		 */
		const onPress = (event: Event) => {
			if (
				!(event.target instanceof Node) ||
				wrap.current?.contains(event.target)
			)
				return;
			setHeld(null);
			/** Stop the click of the press that closed the menu, when it is not on a control. */
			const onClick = (click: Event) => {
				if (
					!(click.target instanceof Element && click.target.closest(OWN_CLICK))
				)
					click.stopPropagation();
			};
			document.addEventListener("click", onClick, {
				capture: true,
				once: true,
			});
			// A press without a click, as in a drag, must not stop the click of a later press.
			document.addEventListener(
				"pointerdown",
				() => document.removeEventListener("click", onClick, true),
				{ capture: true, once: true },
			);
		};
		document.addEventListener("pointerdown", onPress, true);
		return () => document.removeEventListener("pointerdown", onPress, true);
	}, [shown]);
	// The facts moved under the open menu. Its actions are no longer what the owner read.
	useEffect(() => {
		if (held !== null && held.facts !== props.facts) close();
	}, [held, props.facts]);
	useLayoutEffect(() => {
		if (!shown) return;
		/** Put the menu at its button, inside the window. */
		const place = () => {
			const box = menu.current;
			const button = wrap.current?.querySelector("button");
			if (!box || !button) return;
			const at = placeMenu(
				button.getBoundingClientRect(),
				{ width: box.offsetWidth, height: box.offsetHeight },
				{ width: window.innerWidth, height: window.innerHeight },
			);
			box.style.top = `${at.top}px`;
			box.style.left = `${at.left}px`;
		};
		place();
		window.addEventListener("resize", place);
		window.addEventListener("scroll", place, true);
		return () => {
			window.removeEventListener("resize", place);
			window.removeEventListener("scroll", place, true);
		};
	}, [shown]);
	// A layout cleanup runs while the row is still in the document, so the focus is known.
	useLayoutEffect(
		() => () => {
			// The row leaves. The focus must not fall to the start of the page.
			if (wrap.current?.contains(document.activeElement))
				screenTitle()?.focus();
		},
		[],
	);
	/** Move between the actions, and close the menu, with the keyboard. */
	const onKey = (event: KeyboardEvent) => {
		const all = items();
		const at = all.indexOf(document.activeElement as HTMLElement);
		const last = all.length - 1;
		const next =
			event.key === "ArrowDown"
				? at >= last
					? 0
					: at + 1
				: event.key === "ArrowUp"
					? at <= 0
						? last
						: at - 1
					: event.key === "Home"
						? 0
						: event.key === "End"
							? last
							: -1;
		if (next >= 0) {
			event.preventDefault();
			all[next]?.focus();
		} else if (event.key === "Escape") {
			// Escape closes the menu and not a dialog around it.
			event.preventDefault();
			event.stopPropagation();
			close();
		} else if (event.key === "Tab") setHeld(null);
	};
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the listeners only keep the events of the menu away from the row. The buttons inside are the controls.
		<span
			ref={wrap}
			class="vw-menu-wrap"
			onPointerDown={keep}
			onPointerUp={keep}
			onMouseDown={keep}
			onMouseUp={keep}
			onClick={keep}
			onKeyDown={keep}
			onKeyUp={keep}
		>
			<Button
				class="vw-btn vw-btn--icon"
				aria-haspopup="menu"
				aria-expanded={shown}
				aria-label={props.label}
				blocked={props.blocked}
				onClick={() =>
					setHeld(
						held === null
							? { actions: props.actions, facts: props.facts }
							: null,
					)
				}
			>
				<Icon name="more" />
			</Button>
			{held !== null && shown ? (
				<div
					ref={menu}
					role="menu"
					class="vw-menu"
					aria-label={props.label}
					onKeyDown={onKey}
				>
					{held.actions.map((action) => (
						<button
							key={action.id}
							type="button"
							role="menuitem"
							tabIndex={-1}
							class={`vw-menu-item${action.danger ? " is-danger" : ""}`}
							onClick={() => {
								close();
								action.run();
							}}
						>
							{action.label}
						</button>
					))}
				</div>
			) : null}
		</span>
	);
}
