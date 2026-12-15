# Metric catalogue: sources

`metric-catalog.json` is written by hand. See
[docs/features/metric-catalog.md](../../../../../docs/features/metric-catalog.md).

The list of metrics, their names, groups and aliases are Aurboda's own.

The conversion factors follow from the molar masses of the substances and the definitions of the
units. They were compared with the SI conversion tables of the AMA Manual of Style and of Labcorp,
and the catalogue tests recompute the molar-mass factors and check them within 0.5 %.

- HbA1c converts between NGSP (%) and IFCC (mmol/mol) with the IFCC/NGSP master equation.
- Prolactin uses 21.2 mIU/L per µg/L (WHO 3rd International Standard 84/500).
- Insulin in pmol/L is not converted, because the published factors disagree (6.945 and 6.0).
- The inch (2.54 cm) and pound (0.45359237 kg) factors are the exact definitions of those units. The
  fitness test, mobility and cognitive test descriptions are Aurboda's own.
- The air pressure factors follow from the definitions of the pascal, the standard inch and millimetre
  of mercury (3386.38866667 Pa and 133.322368 Pa), and the temperature offsets and factors from the
  definitions of the Fahrenheit and Kelvin scales.
- `blood_urea_nitrogen` is kept apart from `urea`, because the same unit, mg/dL, means a different
  amount for the two: BUN counts the nitrogen only.
