"""Synthetic example of the Case File text sent to the Lead Examiner."""

from backend.schemas.chain import DocumentedTransaction, SourceRef
from backend.services.verification.case_file import (
    CaseFile,
    DocumentEntry,
    ProofDocument,
    Property,
    Request,
    Transfer,
)
from backend.services.verification.context import render_case_file
from backend.services.verification.gates import GateContext


def case_file_reference() -> str:
    transaction = DocumentedTransaction(
        transaction_number="912/2019",
        transaction_type="Sale",
        executed_date="01-08-2019",
        transferors=["Meera Hegde"],
        transferees=["Anika Rao"],
        summary_points=["The EC reports a sale of Site 14."],
        source_refs=[SourceRef(doc_id="EC", filename="encumbrance-certificate.pdf")],
        evidence_status="register_reported",
    )
    case = CaseFile(
        case_id="SYN-REFERENCE",
        transfers=[
            Transfer(
                id="PA-TC-0001",
                transaction=transaction,
                property=Property(survey="Site 14", type="layout_site"),
                summary="The EC reports the sale. The deed is outstanding.",
                documents=[
                    ProofDocument(
                        name="Certified sale deed No. 912/2019",
                        proves="Shows the conveyance and schedule of Site 14.",
                        status="missing",
                        request_id="R1",
                    )
                ],
            )
        ],
        documents={
            "EC": DocumentEntry(
                doc_id="EC",
                filename="encumbrance-certificate.pdf",
                document_type="ENCUMBRANCE_CERTIFICATE",
                summary="Reports the 2019 sale of Site 14.",
            )
        },
        requests=[
            Request(
                id="R1",
                document="Certified sale deed No. 912/2019",
                reason="Shows the conveyance and schedule of Site 14.",
                needed_for=["PA-TC-0001"],
            )
        ],
    )
    return render_case_file(case, GateContext(case=case, text_of=lambda _: ""), lean=True)
