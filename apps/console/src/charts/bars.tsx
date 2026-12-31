/**
 * A list of horizontal bars on one scale: one row for each named value, with the name, the bar
 * and the exact value as text. Each row has the same columns, so the length of a bar is a value.
 * @packageDocumentation
 */
import type { ComponentChildren, JSX } from "preact";
import { useId } from "preact/hooks";

/** One part of a bar. */
export interface BarPart {
	/** Value of the part, on the scale of the list. */
	readonly value: number;
	/** True for a part of the second series, which has stripes. */
	readonly second?: boolean;
}

/** One row of a bar list. */
export interface BarRow {
	/** Identity of the row in the list. */
	readonly key: string;
	/** Name of the row. Text from the server is a text node here, never markup. */
	readonly name: string;
	/** A control after the name, such as a help button. */
	readonly after?: ComponentChildren;
	/** Text below the name: the values of the parts. */
	readonly detail?: string;
	/** Parts of the bar, in order from the base. Absent for a row without a bar. */
	readonly parts?: readonly BarPart[];
	/** The value as text, at the end of the row. */
	readonly value: string;
}

/** Properties of a bar list. */
interface BarListProps {
	/** Name of the list for assistive technology. */
	label: string;
	rows: readonly BarRow[];
	/**
	 * Value at the full length of a bar. `null` draws no bar: the list then shows the names and
	 * the values only, for values that have nothing to compare with.
	 */
	max: number | null;
	/**
	 * True when `max` is a limit. Each bar then has a track of the full length behind it, so
	 * the bar shows as a part of the limit.
	 */
	track?: boolean;
	/** One more class for the list. */
	class?: string;
}

/**
 * The fill of the second series: its color with stripes of the page color. It goes in the
 * `defs` of an SVG, and a mark uses it as `url(#id)`.
 */
export function Stripes({ id }: { id: string }): JSX.Element {
	return (
		<pattern
			id={id}
			width="6"
			height="6"
			patternUnits="userSpaceOnUse"
			patternTransform="rotate(45)"
		>
			<rect width="6" height="6" class="vw-chart-s2" />
			<line x1="1" y1="0" x2="1" y2="6" class="vw-chart-stripe" />
		</pattern>
	);
}

/** Give the percentage of a value on the scale, with at most one decimal. */
function percent(value: number, max: number): string {
	return `${Math.round((value / max) * 1000) / 10}%`;
}

/**
 * A list of horizontal bars. The value of each row is text at the end of its row, so no value
 * needs a hover. A bar has a track behind it only when the scale ends at a limit. A row without
 * parts has no bar and no track.
 */
export function BarList(props: BarListProps): JSX.Element {
	const pattern = useId();
	const { max } = props;
	const drawn = max !== null && max > 0;
	return (
		<>
			{drawn ? (
				<svg class="vw-sr" width="0" height="0" aria-hidden="true">
					<defs>
						<Stripes id={pattern} />
					</defs>
				</svg>
			) : null}
			<ul
				class={`vw-bars${drawn ? "" : " vw-bars--plain"}${props.class ? ` ${props.class}` : ""}`}
				aria-label={props.label}
			>
				{props.rows.map((row) => {
					let start = 0;
					return (
						<li key={row.key} class={row.parts ? undefined : "is-plain"}>
							<span class="vw-bar-name">
								<span class="vw-help-row">
									<b>{row.name}</b>
									{row.after}
								</span>
								{row.detail ? <small>{row.detail}</small> : null}
							</span>
							{drawn && row.parts ? (
								<svg class="vw-bar" aria-hidden="true">
									{props.track ? (
										<rect
											class="vw-bar-track"
											width="100%"
											height="12"
											rx="2"
										/>
									) : null}
									{row.parts.map((part, index) => {
										const x = start;
										start += part.value;
										if (part.value <= 0) return null;
										return (
											<rect
												key={index}
												class={
													part.second
														? "vw-chart-bar is-hatched"
														: "vw-chart-bar vw-chart-s1"
												}
												fill={part.second ? `url(#${pattern})` : undefined}
												x={percent(x, max)}
												width={percent(part.value, max)}
												height="12"
												rx="2"
											/>
										);
									})}
								</svg>
							) : null}
							<span class="vw-bar-value">{row.value}</span>
						</li>
					);
				})}
			</ul>
		</>
	);
}
