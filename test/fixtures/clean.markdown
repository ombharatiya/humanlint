# The night the cache lied

We found the bug at 2 a.m. It was not where anyone looked first.

The dashboard said every order had shipped. The warehouse said half of them were still on the shelf. Someone had to be wrong, and for three hours we assumed it was the warehouse.

It wasn't.

Our read path went through a cache that kept order status for ten minutes. That was fine when status changed once a day. Then the team added partial shipments, and a single order could flip four times in an hour. The cache held whichever value it saw first.

So the numbers were old. Not wrong in the database, just stale on the screen.

I want to be honest about how long this took. We read logs. We blamed the queue. One of us rebooted a worker that had nothing to do with it, which felt productive for about a minute.

What finally cracked it was boring. Priya printed the raw rows next to the dashboard and read them out loud, one by one, until the mismatch was obvious to everyone in the call.

We cut the TTL to thirty seconds that night. The next week we moved status off the cache entirely and kept the cache for the product catalog, where ten minutes of staleness costs nothing.

Two lessons stuck. Caches encode an assumption about how often data changes, and nobody writes that assumption down. And when two systems disagree, the cheapest test is to look at the raw data with your own eyes before you form a theory.

We now put the TTL and the reason for it in a comment next to every cache we add. It takes ten seconds.

The warehouse team got an apology and a box of donuts. They earned both.
