// URL parameter for a bucket: its name when unique among the owner's buckets
// (readable URLs like ?bucket=Girokonto), otherwise its number.
type BucketRef = { id: string; number: number; name: string };

export function bucketParam(bucket: BucketRef, buckets: BucketRef[]) {
  const unique = buckets.filter((item) => item.name === bucket.name).length === 1;
  return unique && !/^\d+$/.test(bucket.name) ? bucket.name : String(bucket.number);
}

export function resolveBucketParam<T extends BucketRef>(param: string, buckets: T[]): T | null {
  const byName = buckets.filter((item) => item.name === param);
  if (byName.length === 1) return byName[0];
  return /^\d+$/.test(param) ? buckets.find((item) => item.number === Number(param)) ?? null : null;
}

export function transactionsHref(bucket: BucketRef, buckets: BucketRef[]) {
  return `/transactions?${new URLSearchParams({ bucket: bucketParam(bucket, buckets) })}`;
}
