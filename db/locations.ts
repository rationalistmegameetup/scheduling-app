import { getTable } from "./db";

export type Location = {
  Name: string;
  "Image url": string;
  Description: string;
  Capacity: number;
  ID: string;
  Color: string;
  Hidden: boolean;
  Bookable: boolean;
  Index: number;
  "Area description"?: string;
};

const FIELDS = [
  "Name",
  "Image url",
  "Description",
  "Capacity",
  "Color",
  "Hidden",
  "Bookable",
  "Index",
  "Area description",
];

async function visibleLocations(): Promise<Location[]> {
  return (await getTable("Locations"))
    .filter((r) => !r.fields.Hidden)
    .map(
      (r) =>
        ({
          ...Object.fromEntries(FIELDS.filter((k) => k in r.fields).map((k) => [k, r.fields[k]])),
          ID: r.id,
        }) as Location
    )
    .sort((a, b) => (a.Index ?? 0) - (b.Index ?? 0));
}

export async function getLocations() {
  return visibleLocations();
}

export async function getBookableLocations() {
  return (await visibleLocations()).filter((l) => l.Bookable);
}
