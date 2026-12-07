export interface AlbertPoints {
  available: number;
  quota: number;
  today: number | null;
  resetsAtMs: number | null;
  fetchedAtMs: number;
}
