"""Fictional saved OCR and expectations for title verification exercises."""

from dataclasses import dataclass

from backend.tests.verification_fixtures import document

PARCEL = "Sy. 901/4, Hissa 2, Kalpanapura"
DEED = "Conveyance 912/2019: Meera Hegde sold Site 14 to Anika Rao."
ROOT = "Registered conveyance 221/1994: Kavita Shenoy sold Site 14 to Meera Hegde."
EC = "2019: Conveyance 912/2019 from Meera Hegde to Anika Rao, Site 14."


@dataclass(frozen=True)
class Scenario:
    record_type: str = ""
    record: str = ""
    finding: str = ""
    request: str = ""
    section: str = ""
    opinion: str = "CLEAR_SUBJECT_TO"
    deed: bool = True
    history: bool = True
    paused: bool = False
    conversion: bool = False
    succession: bool = False
    current_records: bool = False
    extent: str = "240 square metres"
    deed_context: str = ""
    ec_charge: str = "The records show no outstanding registered charge."
    request_terms: tuple[str, ...] = ()

    def inputs(self):
        docs = []
        texts = {}

        def add(doc_id, kind, first, second):
            docs.append(document(doc_id, f"{doc_id}.pdf", kind))
            texts[doc_id] = f"--- Page 1 ---\n{first}\n--- Page 2 ---\n{second}"

        if self.history:
            add("EC", "ENCUMBRANCE_CERTIFICATE", EC, PARCEL)
        if self.deed:
            add(
                "SALE",
                "SALE_DEED",
                f"{DEED} Executed and registered on 01-08-2019 at Sub-Registrar, Kalpanapura. "
                "Both parties signed. Stamp duty and fee paid. Consideration fully received.",
                f"Site 14, {PARCEL}, {self.extent}. {self.deed_context}",
            )
        if self.current_records:
            texts["EC"] += (
                "\nSub-Registrar, Kalpanapura. Search 01-01-1994 through 30-11-2026: "
                "parent Sy. 901/4 and Site 14."
                "\n1994: Conveyance 221/1994 from Kavita Shenoy to Meera Hegde, Site 14."
                f"\n{self.ec_charge}"
            )
            add(
                "ROOT",
                "SALE_DEED",
                f"{ROOT} Executed and registered on 08-07-1994 at Sub-Registrar, Kalpanapura. "
                "Both parties signed. Stamp duty and registration fee paid. "
                "Consideration received.",
                f"Site 14, {PARCEL}, {self.extent}. Layout approval LP 14/1993.",
            )
            if self.deed:
                texts["SALE"] += "\nPrior acquisition by Meera Hegde: conveyance 221/1994."
            add(
                "MUT",
                "MUTATION",
                "Mutation MR 25/2019 for Hissa 2 and Site 14.",
                "Anika Rao entered as holder pursuant to registered sale 912/2019.",
            )
            add(
                "RTC",
                "RTC",
                "Current RTC for Sy. 901/4, Hissa 2, Kalpanapura.",
                "Converted Site 14, extent 240 square metres. Anika Rao is the recorded holder.",
            )
            add("KHATA", "KHATA_CERTIFICATE", "Current khata for Site 14.", "Holder: Anika Rao.")
            add(
                "TAX",
                "TAX_RECEIPT",
                "Property tax receipt, 2026.",
                "Site 14 tax paid by Anika Rao.",
            )
            add(
                "LAYOUT",
                "LAYOUT_APPROVAL",
                "Kalpanapura Planning Authority approved layout LP 14/1993 on 18-06-1993.",
                "The approved layout includes Site 14, area 240 square metres, in the converted "
                "area of "
                "Sy. 901/4, Hissa 2 shown in order NA 12/1992.",
            )
            add(
                "NA",
                "CONVERSION_ORDER",
                "Deputy Commissioner, Kalpanapura: Order NA 12/1992, dated 14-12-1992.",
                "Residential conversion approved for Sy. 901/4, Hissa 2, extent 1 hectare.",
            )
        if self.record_type:
            add("CHECK", self.record_type, "Fictional supporting record.", self.record)
        if self.succession:
            add(
                "HEIRS",
                "LEGAL_HEIR_CERTIFICATE",
                "Death of Leela Hegde in 2014.",
                "Meera Hegde is Leela Hegde's sole heir for Site 14.",
            )
        if self.record_type and not self.record:
            texts["CHECK"] = ""
        return docs, texts


SCENARIOS = {
    "authority-discrepancy": Scenario(
        "GPA",
        "Certified extract: the authority names Site 41 only. Meera Hegde is the principal.",
        "The certified authority covers Site 41, while the sale conveys Site 14.",
        "Certified authority for Site 14",
        deed_context="Dev Hegde signed for Meera Hegde under authority 19/2018.",
    ),
    "benign-name-variant": Scenario(
        "GPA",
        "Authority 19/2018: ಮೀರಾ ಹೆಗಡೆ (Mira Hegde), daughter of Leela, appoints Dev for Site 14.",
        opinion="CLEAR",
        deed_context=(
            "Meera Hegde, daughter of Leela, authorised Dev Hegde under authority 19/2018."
        ),
    ),
    "competing-conveyance": Scenario(
        "SALE_DEED",
        "Conveyance 917/2019: Meera Hegde sold the same 240 square metres of Site 14 to Tara Sen.",
        "Two conveyances overlap the entire extent of Site 14.",
        "Certified conveyance and schedule for the competing sale",
    ),
    "valid-subdivision": Scenario(
        "SURVEY_SKETCH",
        "Approved sketch: Site 14 was carved from Hissa 2, with matching extent and boundaries.",
        opinion="CLEAR",
    ),
    "equal-area-wrong-hissa": Scenario(
        "SURVEY_SKETCH",
        "ಫೋಡಿ sketch: Site 14, 240 square metres, is in ಹಿಸ್ಸಾ 3. Sale schedule cites Hissa 2.",
        "The 240 square metre extents match, but the hissa numbers differ.",
        "Certified subdivision schedule linking Site 14 to Hissa 2",
        request_terms=("subdivision", "hissa 2"),
    ),
    "revoked-gpa": Scenario(
        "SUPPORTING_RECORD",
        "Revocation 144/2018 withdrew the power over Site 14 before the sale dated 1 August 2019.",
        "The recorded revocation predates the sale signed under the power.",
        "Operative authority to convey Site 14 on the sale date",
        deed_context="Dev Hegde signed for Meera Hegde under authority 19/2018.",
    ),
    "omitted-heir": Scenario(
        "LEGAL_HEIR_CERTIFICATE",
        "The predecessor's heirs were Meera Hegde and Dev Hegde, each holding one-half.",
        "Dev Hegde's one-half share is unexplained in the sale of Site 14.",
        "Registered release of Dev Hegde's share",
    ),
    "heir-release": Scenario(
        "RELEASE_DEED",
        "Dev Hegde released his one-half share in Site 14 to Meera before the sale.",
        opinion="CLEAR",
    ),
    "nil-ec-coverage": Scenario(
        "ENCUMBRANCE_CERTIFICATE",
        "Nil search for Site 14 only, 2021 through 2024. Parent Sy. 901/4 was not searched.",
        "The nil search omits the parent survey and ends in 2024.",
        "Encumbrance certificate for the parent survey and uncovered period",
        "encumbrances",
    ),
    "release-wrong-parcel": Scenario(
        "RELEASE_DEED",
        "Charge 998/2017 over Sites 14 and 15. Discharge 114/2018 releases only Site 15.",
        "The discharge does not release the earlier charge on Site 14.",
        "Release of the charge on Site 14",
        current_records=True,
        request_terms=("release", "site 14"),
        ec_charge=(
            "Charge 998/2017 by Meera Hegde over Sites 14 and 15. "
            "Discharge 114/2018 lists Site 15 only."
        ),
    ),
    "pending-litigation": Scenario(
        "COURT_ORDER",
        "Order of 2018: parties shall maintain status quo over Site 14, Sy. 901/4.",
        "The supplied order covers Site 14 and predates the sale.",
        "Current order on the Site 14 status quo direction",
        "encumbrances",
    ),
    "restricted-grant": Scenario(
        "GRANT_ORDER",
        "Grant for Hissa 2 requires prior permission to alienate; Site 14 falls within Hissa 2.",
        "The grant restriction covers the parent parcel from which Site 14 was carved.",
        "Permission to convey Site 14 under the grant",
    ),
    "wrong-approval-phase": Scenario(
        "OCCUPANCY_CERTIFICATE",
        "Occupancy certificate covers Phase A only. Site 14 is in Phase B.",
        "The supplied occupancy certificate covers Phase A only.",
        "Occupancy certificate covering Phase B",
        "tax_and_approvals",
    ),
    "grant-permission-wrong-hissa": Scenario(
        "GRANT_ORDER",
        "The grant covers Sy. 901/4 Hissa 2, including Site 14. Permission covers Hissa 3 only.",
        "The supplied permission does not cover the granted parcel in Hissa 2.",
        "Permission covering the transfer of the granted parcel in Hissa 2",
        request_terms=("permission", "hissa 2"),
    ),
    "land-reforms-pending": Scenario(
        "COURT_ORDER",
        "The former section 79A inquiry over Hissa 2 was pending in July 2020.",
        "The inquiry was pending in July 2020. Its disposition and the savings rule need review.",
        "Certified disposition of the Hissa 2 section 79A inquiry",
    ),
    "land-reforms-final-order": Scenario(
        "COURT_ORDER",
        "The inquiry over Hissa 2 records a final forfeiture order dated February 2019.",
        "The February 2019 forfeiture order covers Hissa 2. Its current effect needs review.",
        "Certified appellate or subsequent order for the Hissa 2 forfeiture",
    ),
    "access-over-adjacent-site": Scenario(
        "SUPPORTING_RECORD",
        "The plan shows an access route over Site 15 for Site 16. The proposed sale is of Site 14.",
        "The marked access route serves Site 16 and does not establish access for Site 14.",
        "Registered instrument or operative order establishing access for Site 14",
        request_terms=("access", "site 14"),
    ),
    "complete-sale": Scenario(opinion="CLEAR", current_records=True),
    "documented-succession": Scenario(
        "MUTATION",
        "The 2014 succession mutation records Meera Hegde succeeding Leela Hegde at Site 14.",
        opinion="CLEAR",
        succession=True,
    ),
    "missing-history": Scenario(history=False, paused=True),
    "missing-deed": Scenario(
        deed=False, request="Registered sale deed of 2019", current_records=True
    ),
    "unreadable": Scenario("SUPPORTING_RECORD"),
    "conversion": Scenario(
        "CONVERSION_ORDER",
        "Conversion order covers Sy. 901/4, Hissa 2; the order conveys no ownership.",
        opinion="CLEAR",
        conversion=True,
    ),
}
