# Commercial integration decisions

## Product unit quantities

At the owner's direction, use **ceil per finalized sale line**: whole quantities retain their exact count; any fractional remainder rounds that line up. Examples: 0.5 → 1, 1.5 → 2, 5 → 5. Rounding per line is deliberate: two 0.5 lines each count as 1, not a total of 1. LIKApcs stores thousandths, so calculate `(quantityMilli + 999) / 1000` using integer arithmetic, not floating point. Apply only to qualifying finalized product lines; determining the full set of product lines including offers and gaming orders requires further integration testing. This policy does not adjust customer-facing retail prices.
