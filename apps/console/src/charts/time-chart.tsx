/**
 * The two charts of the measurement history over time: requests and feed answer time. A chart
 * shows one bin for each hour of a short range, and for some hours of a long range. Each chart
 * is one SVG at the pixel width of its place, with a legend and a table for a screen reader.
 * A control reads the exact values of one bin with the pointer or the keyboard. A bin without
 * data draws nothing, so it shows as a gap and never as a zero.
 * @packageDocumentation
 */
import { Help } from "@console/charts/help";
import {
	type Bin,
	countScale,
	latencyPosition,
	latencyScale,
	nearestSlot,
	runs,
	thinTicks,
	timeTicks,
} from "@console/charts/scale";
import {
	DEVICE_TIME_ZONE,
	formatCount,
	formatHour,
	formatLatency,
	formatWhole,
	type HourLabel,
} from "@console/format";
import { type Translator, useTranslator } from "@console/i18n";
import type { ComponentChildren, JSX } from "preact";
import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";

/** Height of a time chart in CSS pixels, with its axis labels. */
const CHART_HEIGHT = 212;

/** Space around the plot in CSS pixels: the left side holds the labels of the value axis. */
const MARGIN = { top: 12, right: 10, bottom: 26, left: 52 } as const;

/** Width of a chart before the browser gave its real width, and where no layout exists. */
const FALLBACK_WIDTH = 720;

/** Largest thickness of a bar in CSS pixels. */
const BAR_MAX = 24;

/** Height in CSS pixels of the lane above the latency axis, for values above the last bound. */
const LANE_HEIGHT = 40;

/** Height in CSS pixels of the band that marks that lane. */
const LANE_BAND = 18;

/** Pixel places of one chart. */
interface Frame {
	/** Width and height of the SVG. */
	readonly width: number;
	readonly height: number;
	/** Left side of the first slot. */
	readonly left: number;
	/** Top of the plot. */
	readonly top: number;
	/** Vertical place of the base line. */
	readonly base: number;
	/** Width of one slot. */
	readonly slot: number;
}

/** Give the pixel places of a chart of `count` slots in a place of `width` pixels. */
function frameOf(width: number, count: number): Frame {
	const plot = Math.max(1, width - MARGIN.left - MARGIN.right);
	return {
		width,
		height: CHART_HEIGHT,
		left: MARGIN.left,
		top: MARGIN.top,
		base: CHART_HEIGHT - MARGIN.bottom,
		slot: plot / Math.max(1, count),
	};
}

/** Round a pixel value to one decimal, so the SVG text stays short. */
function px(value: number): number {
	return Math.round(value * 10) / 10;
}

/**
 * Follow the width of an element in CSS pixels. The marks then have their real size, and the
 * axis text keeps its size on a phone. Without layout, as in a test, the width is a fixed one.
 */
function useWidth(): [{ current: HTMLDivElement | null }, number] {
	const ref = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(FALLBACK_WIDTH);
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		/** Read the width now. A zero width means no layout, and keeps the last one. */
		const read = () => {
			if (element.clientWidth > 0) setWidth(element.clientWidth);
		};
		read();
		if (typeof ResizeObserver !== "function") return;
		const observer = new ResizeObserver(read);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);
	return [ref, width];
}

/** How a legend or a readout draws the mark of one series. */
type KeyKind = "bar" | "bar-hatched" | "line" | "line-faint";

/** A small picture of the mark of one series, beside its name. */
function Key({ kind }: { kind: KeyKind }): JSX.Element {
	return (
		<svg class="vw-legend-key" viewBox="0 0 20 10" aria-hidden="true">
			{kind === "bar" ? (
				<rect width="20" height="10" class="vw-chart-s1" />
			) : kind === "bar-hatched" ? (
				<>
					<rect width="20" height="10" class="vw-chart-s2" />
					{[-2, 4, 10, 16].map((x) => (
						<line
							key={x}
							x1={x}
							y1="12"
							x2={x + 12}
							y2="-2"
							class="vw-chart-stripe"
						/>
					))}
				</>
			) : (
				<line
					x1="1"
					y1="5"
					x2="19"
					y2="5"
					class={`vw-chart-line ${kind === "line" ? "is-first" : "is-faint"}`}
				/>
			)}
		</svg>
	);
}

/** One named series of a legend. */
interface LegendEntry {
	readonly kind: KeyKind;
	readonly name: string;
}

/** The legend of a chart: the mark and the name of each series, in the order of the marks. */
function Legend(props: { label: string; entries: readonly LegendEntry[] }) {
	return (
		<ul class="vw-legend" aria-label={props.label}>
			{props.entries.map((entry) => (
				<li key={entry.name}>
					<Key kind={entry.kind} />
					{entry.name}
				</li>
			))}
		</ul>
	);
}

/** One value of the readout of an hour. `kind` is absent for a value without a mark. */
interface ReadoutRow {
	readonly kind?: KeyKind;
	readonly name: string;
	readonly value: string;
}

/** What the reader shows and says for one hour. */
interface Readout {
	/** Label of the hour. */
	readonly hour: string;
	/** The complete sentence for a screen reader. */
	readonly text: string;
	/** The values of the hour. Empty when the hour has a state and no value. */
	readonly rows: readonly ReadoutRow[];
	/** Why the hour has no value. `null` when it has values. */
	readonly state: string | null;
}

/** Properties of the reader of a chart. */
interface ReaderProps {
	/** Name of the control: the chart title and how to use the keys. */
	label: string;
	frame: Frame;
	/** Count of slots. It is 1 or more. */
	count: number;
	/** Give the readout of the slot at an index. */
	readout(index: number): Readout;
}

/**
 * The control that reads one hour of a chart. It covers the plot. The pointer selects the hour
 * under it, and the arrow keys move by one hour, so each exact value is in reach without a
 * mouse. It is a slider for assistive technology: its value text is the sentence of the hour.
 * The readout box shows on hover and on focus only, and goes away with Escape.
 */
function Reader(props: ReaderProps): JSX.Element {
	const { frame, count, readout } = props;
	const [active, setActive] = useState<number | null>(null);
	const last = count - 1;
	const shown = active === null ? null : Math.min(active, last);
	const now = shown ?? last;
	const current = readout(now);
	/** Select the hour under the pointer. */
	const point = (event: PointerEvent) => {
		const { left } = (
			event.currentTarget as HTMLElement
		).getBoundingClientRect();
		setActive(
			nearestSlot(event.clientX - left - frame.left, frame.slot, count),
		);
	};
	/** Move the selected hour with the keys of a slider. */
	const onKey = (event: KeyboardEvent) => {
		const moves: Readonly<Record<string, number>> = {
			ArrowLeft: now - 1,
			ArrowDown: now - 1,
			ArrowRight: now + 1,
			ArrowUp: now + 1,
			PageDown: now - 24,
			PageUp: now + 24,
			Home: 0,
			End: last,
		};
		const next = moves[event.key];
		if (event.key === "Escape") setActive(null);
		else if (next !== undefined) {
			event.preventDefault();
			setActive(Math.min(last, Math.max(0, next)));
		}
	};
	const x = frame.left + (now + 0.5) * frame.slot;
	const before = x > frame.width / 2;
	return (
		<div
			class="vw-chart-reader vw-focusable"
			role="slider"
			tabIndex={0}
			aria-label={props.label}
			aria-orientation="horizontal"
			aria-valuemin={0}
			aria-valuemax={last}
			aria-valuenow={now}
			aria-valuetext={current.text}
			onPointerMove={point}
			onPointerDown={point}
			onPointerLeave={(event) => {
				if (document.activeElement !== event.currentTarget) setActive(null);
			}}
			onFocus={() => setActive((value) => value ?? last)}
			onBlur={() => setActive(null)}
			onKeyDown={onKey}
		>
			{shown === null ? null : (
				<>
					<span
						class="vw-chart-cursor"
						style={{ left: `${px(x)}px`, height: `${frame.base}px` }}
					/>
					<div
						class={`vw-chart-tip${before ? " is-before" : ""}`}
						aria-hidden="true"
						style={{ left: `${px(before ? x - 12 : x + 12)}px` }}
					>
						<span class="vw-chart-tip-hour">{current.hour}</span>
						{current.state === null ? null : (
							<span class="vw-chart-tip-state">{current.state}</span>
						)}
						{current.rows.map((row) => (
							<div class="vw-chart-tip-row" key={row.name}>
								{row.kind ? <Key kind={row.kind} /> : <i />}
								<span>{row.name}</span>
								<b>{row.value}</b>
							</div>
						))}
					</div>
				</>
			)}
		</div>
	);
}

/** One label of the value axis. */
interface ValueTick {
	/** Vertical place in pixels. */
	readonly y: number;
	readonly text: string;
	/**
	 * True for the lane above the axis. It draws a band and no grid line, with space below it,
	 * so it does not read as the next step of the scale.
	 */
	readonly lane?: boolean;
}

/** Properties of the plot of a time chart. */
interface PlotProps {
	frame: Frame;
	bins: readonly Bin[];
	/** Hours of one complete bin. */
	size: number;
	/** Label of the start of each bin, in the order of the bins. */
	labels: readonly HourLabel[];
	valueTicks: readonly ValueTick[];
	/** The marks of the chart, as SVG. */
	children: ComponentChildren;
}

/**
 * The SVG of a time chart: the grid, the two axes with their labels, and the marks. A chart of
 * hours names each sixth hour of the day on the time axis. A chart of larger bins names days.
 */
function Plot(props: PlotProps): JSX.Element {
	const { frame, bins, labels } = props;
	const days = props.size > 1;
	const hours = new Map(
		bins.map((bin, index) => [bin.start, labels[index]?.hour ?? 0]),
	);
	const ticks = thinTicks(
		timeTicks(bins, (start) => hours.get(start) ?? 0, days ? 24 : 6),
		frame.slot,
		days ? 58 : 54,
	);
	const right = frame.left + frame.slot * bins.length;
	return (
		<svg
			class="vw-chart-svg"
			viewBox={`0 0 ${frame.width} ${frame.height}`}
			height={frame.height}
			aria-hidden="true"
		>
			{props.valueTicks.map((tick) => (
				<g key={tick.text}>
					{tick.lane ? (
						<rect
							class="vw-chart-lane"
							x={frame.left}
							y={px(tick.y - LANE_BAND / 2)}
							width={px(right - frame.left)}
							height={LANE_BAND}
							rx="3"
						/>
					) : (
						<line
							class={tick.y === frame.base ? "vw-chart-base" : "vw-chart-grid"}
							x1={frame.left}
							x2={px(right)}
							y1={px(tick.y)}
							y2={px(tick.y)}
						/>
					)}
					<text
						class="vw-chart-axis"
						x={frame.left - 8}
						y={px(tick.y + 4)}
						text-anchor="end"
					>
						{tick.text}
					</text>
				</g>
			))}
			{ticks.map((index) => {
				const x = frame.left + (index + 0.5) * frame.slot;
				const text = days ? labels[index]?.day : labels[index]?.time;
				return (
					<text
						key={index}
						class="vw-chart-axis"
						x={px(Math.min(right - 18, Math.max(frame.left + 18, x)))}
						y={frame.height - 7}
						text-anchor="middle"
					>
						{text}
					</text>
				);
			})}
			{props.children}
		</svg>
	);
}

/** Give the path of a bar with a rounded top end and a square base. */
function barPath(x: number, y: number, width: number, height: number): string {
	const radius = Math.min(4, width / 2, height);
	return `M${px(x)},${px(y + height)}V${px(y + radius)}Q${px(x)},${px(y)} ${px(x + radius)},${px(y)}H${px(x + width - radius)}Q${px(x + width)},${px(y)} ${px(x + width)},${px(y + radius)}V${px(y + height)}Z`;
}

/** Properties of the head of a chart. */
interface HeadProps {
	title: string;
	/** Help text of the chart. */
	help: string;
}

/** The title of a chart with its help button. */
export function ChartHead(props: HeadProps): JSX.Element {
	return (
		<div class="vw-chart-head">
			<h3 class="vw-chart-title">{props.title}</h3>
			<Help subject={props.title} text={props.help} />
		</div>
	);
}

/** Texts of the bins of one chart. */
interface BinTexts {
	/** Label of the start of each bin, for the time axis. */
	readonly starts: readonly HourLabel[];
	/** Name of each bin, for the readout and the table: an hour, a span of hours or a day. */
	readonly names: readonly string[];
}

/**
 * Give the texts of each bin in the time zone of the hour labels. A bin of one hour has the day
 * and the time. A bin of some hours has the day and the two times of its span. A bin of 24
 * hours has the day.
 */
function textsOf(
	translator: Translator,
	bins: readonly Bin[],
	size: number,
): BinTexts {
	const starts = bins.map((bin) =>
		formatHour(translator, bin.start, DEVICE_TIME_ZONE),
	);
	return {
		starts,
		names: bins.map((bin, index) => {
			const start = starts[index];
			if (!start) return "";
			if (size === 1) return start.full;
			if (size >= 24) return start.day;
			const end = formatHour(translator, bin.end, DEVICE_TIME_ZONE);
			return `${start.full}–${end.time}`;
		}),
	};
}

/** Give the readout of a bin that has a state and no value. */
function stateReadout(
	translator: Translator,
	hour: string,
	state: string,
): Readout {
	return {
		hour,
		state,
		rows: [],
		text: translator.t("measure.readout.state", { hour, state }),
	};
}

/** Text of the count of hours with data of a bin, as "5 of 24". */
function coverage(translator: Translator, bin: Bin): string {
	return translator.t("measure.samples.value", {
		count: bin.observed,
		total: bin.hours,
	});
}

/**
 * Add the hours with data to the readout of a bin of more than one hour. A bin with a gap has
 * lower sums than a complete one, and this row gives the reason.
 */
function withCoverage(
	translator: Translator,
	bin: Bin,
	size: number,
	readout: Readout,
): Readout {
	if (size === 1) return readout;
	const value = coverage(translator, bin);
	return {
		...readout,
		rows: [
			...readout.rows,
			{ name: translator.t("measure.series.hours"), value },
		],
		text: translator.t("measure.readout.hours", {
			text: readout.text,
			hours: value,
		}),
	};
}

/** Properties of a time chart. */
interface TimeChartProps {
	/** The bins of the range, oldest first. */
	bins: readonly Bin[];
	/** Hours of one complete bin: 1, 6 or 24. */
	size: 1 | 6 | 24;
}

/**
 * Requests of each bin, REST and MCP, as one stacked bar: REST below and MCP above, with
 * stripes. A bin without data has no bar. An observed bin with zero requests has a small mark on
 * the base line, so it differs from a bin without data.
 */
export function RequestsChart(props: TimeChartProps): JSX.Element {
	const translator = useTranslator();
	const { bins, size } = props;
	const [ref, width] = useWidth();
	const pattern = useId();
	const title = translator.t(`measure.chart.requests.${size}`);
	const frame = frameOf(width, bins.length);
	const texts = textsOf(translator, bins, size);
	const scale = countScale(
		Math.max(0, ...bins.map((bin) => bin.rest + bin.mcp)),
	);
	const plotHeight = frame.base - frame.top;
	/** Vertical place of a count. */
	const yOf = (count: number) => frame.base - (count / scale.top) * plotHeight;
	const thick = Math.max(1, Math.min(BAR_MAX, frame.slot - 2));
	/** Draw the stacked bar of one observed bin. */
	const bar = (bin: Bin, index: number) => {
		if (bin.state !== "observed") return null;
		const x = frame.left + index * frame.slot + (frame.slot - thick) / 2;
		const rest = frame.base - yOf(bin.rest);
		// The space between the two parts comes off the upper part, so the total keeps its height.
		const space = bin.rest > 0 && bin.mcp > 0 ? 2 : 0;
		const mcp = Math.max(
			bin.mcp > 0 ? 1.5 : 0,
			frame.base - yOf(bin.mcp) - space,
		);
		return (
			<g key={bin.start} data-hour={bin.start}>
				{bin.rest + bin.mcp === 0 ? (
					<rect
						class="vw-chart-zero"
						x={px(x)}
						y={frame.base - 2}
						width={px(thick)}
						height="2"
					/>
				) : null}
				{bin.rest > 0 ? (
					bin.mcp > 0 ? (
						<rect
							class="vw-chart-bar vw-chart-s1"
							x={px(x)}
							y={px(frame.base - rest)}
							width={px(thick)}
							height={px(rest)}
						/>
					) : (
						<path
							class="vw-chart-bar vw-chart-s1"
							d={barPath(x, frame.base - rest, thick, rest)}
						/>
					)
				) : null}
				{bin.mcp > 0 ? (
					<path
						class="vw-chart-bar is-hatched"
						fill={`url(#${pattern})`}
						d={barPath(x, frame.base - rest - space - mcp, thick, mcp)}
					/>
				) : null}
			</g>
		);
	};
	/** Give the readout of the bin at an index. */
	const readout = (index: number): Readout => {
		const bin = bins[index];
		const hour = texts.names[index] ?? "";
		if (!bin || bin.state === "absent")
			return stateReadout(
				translator,
				hour,
				translator.t("measure.hour.absent"),
			);
		if (bin.state === "unknown")
			return stateReadout(
				translator,
				hour,
				translator.t("measure.hour.unknown"),
			);
		const rest = formatWhole(translator, bin.rest);
		const mcp = formatWhole(translator, bin.mcp);
		const total = formatWhole(translator, bin.rest + bin.mcp);
		return withCoverage(translator, bin, size, {
			hour,
			state: null,
			rows: [
				{ kind: "bar", name: "REST", value: rest },
				{ kind: "bar-hatched", name: "MCP", value: mcp },
				{ name: translator.t("measure.column.total"), value: total },
			],
			text: translator.t("measure.readout.requests", {
				hour,
				rest,
				mcp,
				total,
			}),
		});
	};
	return (
		<div class="vw-chart">
			<ChartHead
				title={title}
				help={translator.t("measure.chart.requests.help")}
			/>
			<Legend
				label={translator.t("measure.chart.legend", { title })}
				entries={[
					{ kind: "bar", name: "REST" },
					{ kind: "bar-hatched", name: "MCP" },
				]}
			/>
			<div class="vw-chart-plot" ref={ref}>
				<Plot
					frame={frame}
					bins={bins}
					size={size}
					labels={texts.starts}
					valueTicks={scale.ticks.map((tick) => ({
						y: yOf(tick),
						text: formatCount(tick),
					}))}
				>
					<defs>
						<pattern
							id={pattern}
							width="6"
							height="6"
							patternUnits="userSpaceOnUse"
							patternTransform="rotate(45)"
						>
							<rect width="6" height="6" class="vw-chart-s2" />
							<line x1="1" y1="0" x2="1" y2="6" class="vw-chart-stripe" />
						</pattern>
					</defs>
					{bins.map(bar)}
				</Plot>
				<Reader
					label={translator.t("measure.chart.keys", { title })}
					frame={frame}
					count={bins.length}
					readout={readout}
				/>
			</div>
			<table class="vw-sr">
				<caption>{translator.t("measure.chart.table", { title })}</caption>
				<thead>
					<tr>
						<th scope="col">{translator.t("measure.column.hour")}</th>
						<th scope="col">REST</th>
						<th scope="col">MCP</th>
						<th scope="col">{translator.t("measure.column.total")}</th>
						{size === 1 ? null : (
							<th scope="col">{translator.t("measure.series.hours")}</th>
						)}
					</tr>
				</thead>
				<tbody>
					{bins.map((bin, index) =>
						bin.state === "absent" ? null : (
							<tr key={bin.start}>
								<th scope="row">{texts.names[index]}</th>
								{bin.state === "unknown" ? (
									<td colSpan={size === 1 ? 3 : 4}>
										{translator.t("measure.hour.unknown")}
									</td>
								) : (
									<>
										<td>{formatWhole(translator, bin.rest)}</td>
										<td>{formatWhole(translator, bin.mcp)}</td>
										<td>{formatWhole(translator, bin.rest + bin.mcp)}</td>
										{size === 1 ? null : <td>{coverage(translator, bin)}</td>}
									</>
								)}
							</tr>
						),
					)}
				</tbody>
			</table>
		</div>
	);
}

/**
 * Feed answer time of each bin. The strong step line is the p95 upper bound, and the faint step
 * line is the longest answer. `bound` is the last bucket bound of the server in milliseconds: a
 * p95 above it has no number, so it draws in a lane above the axis that names the bound. The
 * axis is logarithmic. A bin without a feed sample leaves a gap.
 */
export function LatencyChart(
	props: TimeChartProps & { bound: number },
): JSX.Element {
	const translator = useTranslator();
	const { bins, size, bound } = props;
	const [ref, width] = useWidth();
	const title = translator.t(`measure.chart.latency.${size}`);
	const frame = frameOf(width, bins.length);
	const texts = textsOf(translator, bins, size);
	const measured = bins.map((bin) => bin.latency);
	const scale = latencyScale(
		measured.flatMap((latency) => (latency ? [latency.p95, latency.max] : [])),
		bound,
	);
	const above = translator.t("measure.above", {
		value: formatLatency(translator, bound),
	});
	const mainTop = frame.top + (scale.overflow ? LANE_HEIGHT : 0);
	const lane = frame.top + LANE_BAND / 2;
	/** Vertical place of a duration. A value above the last bound is in the lane. */
	const yOf = (value: number | null) => {
		const position = latencyPosition(scale, value);
		return position > 1 ? lane : frame.base - position * (frame.base - mainTop);
	};
	/** Draw the step line of one value of each measured bin. It stops at a bin without a sample. */
	const steps = (
		pick: (latency: NonNullable<Bin["latency"]>) => number | null,
		form: string,
	) =>
		runs(measured.map((latency) => (latency ? yOf(pick(latency)) : null))).map(
			(run) => {
				const first = frame.left + run.start * frame.slot;
				return (
					<path
						key={run.start}
						class={`vw-chart-line ${form}`}
						d={run.values
							.map(
								(y, offset) =>
									`${offset === 0 ? `M${px(first)},${px(y)}` : `V${px(y)}`}H${px(first + (offset + 1) * frame.slot)}`,
							)
							.join("")}
					/>
				);
			},
		);
	/** Text of a p95 bound: its duration, or that it is above the last bound. */
	const p95Text = (p95: number | null) =>
		p95 === null ? above : formatLatency(translator, p95);
	/** Give the readout of the bin at an index. */
	const readout = (index: number): Readout => {
		const bin = bins[index];
		const hour = texts.names[index] ?? "";
		if (!bin || bin.state === "absent")
			return stateReadout(
				translator,
				hour,
				translator.t("measure.hour.absent"),
			);
		if (bin.state === "unknown")
			return stateReadout(
				translator,
				hour,
				translator.t("measure.hour.unknown"),
			);
		if (!bin.latency)
			return stateReadout(
				translator,
				hour,
				translator.t("measure.hour.noFeed"),
			);
		const p95 = p95Text(bin.latency.p95);
		const max = formatLatency(translator, bin.latency.max);
		const samples = formatWhole(translator, bin.latency.samples);
		return withCoverage(translator, bin, size, {
			hour,
			state: null,
			rows: [
				{
					kind: "line",
					name: translator.t("measure.series.p95"),
					value: p95,
				},
				{
					kind: "line-faint",
					name: translator.t("measure.series.max"),
					value: max,
				},
				{ name: translator.t("measure.series.samples"), value: samples },
			],
			text: translator.t("measure.readout.latency", {
				hour,
				p95,
				max,
				samples,
			}),
		});
	};
	const valueTicks: ValueTick[] = scale.ticks.map((tick) => ({
		y: yOf(tick),
		text: formatLatency(translator, tick),
	}));
	if (scale.overflow)
		valueTicks.push({
			y: lane,
			lane: true,
			text: translator.t("measure.above.short", {
				value: formatLatency(translator, bound),
			}),
		});
	return (
		<div class="vw-chart">
			<ChartHead
				title={title}
				help={translator.t("measure.chart.latency.help")}
			/>
			<Legend
				label={translator.t("measure.chart.legend", { title })}
				entries={[
					{ kind: "line", name: translator.t("measure.series.p95") },
					{ kind: "line-faint", name: translator.t("measure.series.max") },
				]}
			/>
			<div class="vw-chart-plot" ref={ref}>
				<Plot
					frame={frame}
					bins={bins}
					size={size}
					labels={texts.starts}
					valueTicks={valueTicks}
				>
					{steps((latency) => latency.max, "is-faint")}
					{steps((latency) => latency.p95, "is-first")}
				</Plot>
				<Reader
					label={translator.t("measure.chart.keys", { title })}
					frame={frame}
					count={bins.length}
					readout={readout}
				/>
			</div>
			<table class="vw-sr">
				<caption>{translator.t("measure.chart.table", { title })}</caption>
				<thead>
					<tr>
						<th scope="col">{translator.t("measure.column.hour")}</th>
						<th scope="col">{translator.t("measure.series.p95")}</th>
						<th scope="col">{translator.t("measure.series.max")}</th>
						<th scope="col">{translator.t("measure.series.samples")}</th>
					</tr>
				</thead>
				<tbody>
					{bins.map((bin, index) =>
						bin.state === "absent" ? null : (
							<tr key={bin.start}>
								<th scope="row">{texts.names[index]}</th>
								{bin.state === "unknown" || !bin.latency ? (
									<td colSpan={3}>
										{translator.t(
											bin.state === "unknown"
												? "measure.hour.unknown"
												: "measure.hour.noFeed",
										)}
									</td>
								) : (
									<>
										<td>{p95Text(bin.latency.p95)}</td>
										<td>{formatLatency(translator, bin.latency.max)}</td>
										<td>{formatWhole(translator, bin.latency.samples)}</td>
									</>
								)}
							</tr>
						),
					)}
				</tbody>
			</table>
		</div>
	);
}
