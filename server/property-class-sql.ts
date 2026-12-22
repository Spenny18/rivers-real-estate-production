/**
 * The board's four classes, from the feed's PropertySubType. Order matters:
 * "Semi Detached (Half Duplex)" contains "detached".
 */
export const CLASS_SQL = `
  CASE
    WHEN lower(property_sub_type) LIKE '%apartment%' THEN 'apartment'
    WHEN lower(property_sub_type) LIKE '%row%' OR lower(property_sub_type) LIKE '%townhouse%' THEN 'row'
    WHEN lower(property_sub_type) LIKE '%semi%' OR lower(property_sub_type) LIKE '%duplex%' THEN 'semi_detached'
    WHEN lower(property_sub_type) LIKE '%detached%' THEN 'detached'
  END`;
