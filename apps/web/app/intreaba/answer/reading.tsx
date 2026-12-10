"use client";

import { createContext, useContext } from "react";

/**
 * Whether the answer on screen is drawn with its sums at the base year's prices (lib/sum-mode.ts; AskPanel decides:
 * the adjustment is on and this answer has that reading). The page says so once, outside the answers (the site's
 * „Ajustat la inflație” tab): no block carries a unit of its own, and nothing in the layout may move when the switch
 * turns. A part of the answer that asks for its own facts asks for them in the answer's reading; a chart says in a
 * year's own tip that the year in progress is not adjusted.
 */
const Reading = createContext(false);
export const AnswerReadingProvider = Reading.Provider;
export const useAdjustedReading = (): boolean => useContext(Reading);

/**
 * The same answer as the source states it, while it is drawn adjusted (null otherwise). What a threshold decides (a
 * row's tags: „în asociere”, „1 contract: N%”) is decided on the source's sums in both readings, as every threshold
 * is: the tags, and with them the rows' heights, are then the same whichever way the switch stands. A block's own
 * state (rows shown, a page) is also kept across the two readings by keying it on this.
 */
const Source = createContext<{ block: string } | null>(null);
export const AnswerSourceProvider = Source.Provider;
/** `data` itself, or its source reading when the answer is drawn adjusted (same block). */
export function useSourceOf<T extends { block: string }>(data: T): T {
  const source = useContext(Source);
  return source && source.block === data.block ? (source as T) : data;
}
