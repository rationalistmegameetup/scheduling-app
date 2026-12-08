//import { CakeIcon, UserGroupIcon } from "@heroicons/react/24/outline";

export type NavItem = {
  name: string;
  href: string;
  icon: any;
};

export const CONSTS = {
  TITLE: "East Coast Rationalist Megameetup",
  DESCRIPTION:
    "The East Coast Rationalist Megameetup is happening from December 18th through 21st, 2026 in New York, NY. Check out the schedule!",
  MULTIPLE_EVENTS: false,
  // If you have multiple events, add your events to the nav bar below
  // If you only have one event, you can leave the array empty
  // Find available icons at https://heroicons.com/
  NAV_ITEMS: [

  ] as NavItem[],
  TIME_ZONE: "America/New_York",
  TIME_OFFSET: "-05:00",
  TIME_YEAR:"2026",
};
