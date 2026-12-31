/**
 * The action menu of a list row. A row with more than one action shows one button, and the
 * actions open below it, so a list keeps one shape for each count of actions.
 * @packageDocumentation
 */
import { Button, Icon } from "@console/ui";
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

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
	/** The actions, in order. */
	actions: readonly MenuAction[];
	/** True while no action can run. The button then stays in the focus order and opens nothing. */
	blocked?: boolean;
}

/**
 * The menu of a row. The button opens it, and the first action then has the focus. The arrow
 * keys, Home and End move between the actions. Escape, Tab, a press outside the menu and the
 * selection of an action close it. After Escape and after a selection, the button has the focus,
 * so a confirmation that the action opens returns the focus to the button when it closes.
 */
export function RowMenu(props: RowMenuProps): JSX.Element {
	const [open, setOpen] = useState(false);
	const wrap = useRef<HTMLSpanElement>(null);
	const shown = open && !props.blocked;
	/** Give the action buttons of the open menu, in order. */
	const items = () =>
		Array.from(
			wrap.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [],
		);
	useEffect(() => {
		if (!shown) return;
		items()[0]?.focus();
		/** Close the menu for a press outside it. */
		const onPress = (event: Event) => {
			if (event.target instanceof Node && !wrap.current?.contains(event.target))
				setOpen(false);
		};
		document.addEventListener("pointerdown", onPress, true);
		return () => document.removeEventListener("pointerdown", onPress, true);
	}, [shown]);
	/** Close the menu and give the focus to its button. */
	const close = () => {
		setOpen(false);
		wrap.current?.querySelector("button")?.focus();
	};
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
		} else if (event.key === "Tab") setOpen(false);
	};
	return (
		<span ref={wrap} class="vw-menu-wrap">
			<Button
				class="vw-btn vw-btn--icon"
				aria-haspopup="menu"
				aria-expanded={shown}
				aria-label={props.label}
				blocked={props.blocked}
				onClick={() => setOpen(!open)}
			>
				<Icon name="more" />
			</Button>
			{shown ? (
				<div
					role="menu"
					class="vw-menu"
					aria-label={props.label}
					onKeyDown={onKey}
				>
					{props.actions.map((action) => (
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
