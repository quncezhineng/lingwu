import type { Dictionary } from "../../types";

/** Symbol dossier view — one screen for the nine field groups (namespace: dossier). */
const dossier = {
  "dossier.title": "Symbol dossier",
  "dossier.refresh": "Refresh",
  "dossier.loadError": "Could not load the dossier",
  /** Missing field group: not an error, just "to fill". */
  "dossier.empty": "To fill",
  /** Non-empty value without any source: cannot be traced back yet. */
  "dossier.unconfirmed": "Unconfirmed",
  "dossier.profile": "Profile",
  "dossier.financials": "Financials",
  "dossier.valuation": "Valuation",
  "dossier.announcements": "Announcements",
  "dossier.sources": "Sources",
  "dossier.views": "Views",
  "dossier.forecast": "Forecast",
  "dossier.events": "Events",
  "dossier.houseRules": "House rules",
  "dossier.countAnnouncements": "{count} filings",
  "dossier.countViews": "{count} notes",
  "dossier.countItems": "{count} items",
  "dossier.countValuation": "{count} metrics",
  "dossier.sourceNotes": "Investment notes",
  "dossier.refreshError": "Refresh failed, please retry",
};

export default dossier satisfies Dictionary;
