/** How many guests behind one network address none of the others may hold up. */
export const ROOM = 1000;

/**
 * What an address may do in all when each ticket (or link) may do `own` in the same time. The ticket's counter comes
 * first, so what it refuses takes nothing from the room. Twice as much, because a ticket's window and the address's do
 * not begin together: a ticket can spend its own twice within one window of the address. So whatever 1,000 guests press,
 * and whenever, none is refused because of the rest.
 */
export const roomFor = (own: number): number => 2 * ROOM * own;
