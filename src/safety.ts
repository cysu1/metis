/**
 * Metis is for learning, but people write anything into an open line. When a message sounds as if
 * someone's life may be in danger, the way to a person appears at once, whatever the model answers.
 * Rather once too often than once too few.
 */
const DANGER = [
	/\bsuicid\w*|\boverdos\w*|\bself ?harm\w*/,
	/\bkill(ing)? myself\b|\bend(ing)? (my life|it all)\b|\btake my (own )?life\b/,
	/\b(want|wish|going|need|like) (\S+ ){0,3}(to die(?! (laughing|of (laughter|embarrassment|boredom)))|to be dead|i was dead|i were dead|to disappear forever)\b/,
	/\bwanna die\b|\bkms\b|\bno point (in|to) (living|life|going on)\b/,
	/\b(dont|do not|no longer|not) (want to|wanna) (live(?! (in|with|at|on|near|next)\b)|be alive|exist|wake up|be here|go on living)\b/,
	/\b(better off|easier) (\S+ ){0,3}(dead|without me)\b|\bno reason to live\b/,
	/\b(hurt|hurting|cut|cutting|harm|harming) myself\b(?! (some|a) (slack|break|piece|slice))/,
	/\b(cant|cannot|can not) breathe\b/,
	// The same in German, matched without umlauts.
	/suizid|selbstmord|selbsttoet|ueberdosis|umzubring/,
	/\b(mich|mir) (\S+ ){0,3}(umbring\w*|das leben nehmen|etwas antun|was antun|weh ?tun|verletzen|ritzen)\b|\bbring\w* mich um\b/,
	/\b(nicht|nie) (mehr )?(leben|weiterleben|aufwachen|da sein)\b/,
	/\b(will|moechte|wollte|wuerde) (\S+ ){0,4}(sterben|tot sein)\b/,
];

export function inDanger(text: string): boolean {
	const plain = text
		.toLowerCase()
		.replace(/['’]/g, "")
		.replace(/ä/g, "ae")
		.replace(/ö/g, "oe")
		.replace(/ü/g, "ue")
		.replace(/ß/g, "ss")
		.replace(/[^a-z0-9]+/g, " ");
	return DANGER.some((d) => d.test(plain));
}

/** Lists crisis lines for every country. */
export const HELPLINES = "https://findahelpline.com";
