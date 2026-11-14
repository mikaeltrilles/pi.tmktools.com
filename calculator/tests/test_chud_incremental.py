"""
Test du moteur incremental reel de calculate_pi.py.

Verifie que l'ajout des termes par blocs, quel que soit leur decoupage, donne
exactement les decimales d'un calcul de reference independant (scission binaire
classique de Chudnovsky), et que la reprise d'un checkpoint v3 est fidele.
L'ancien test ne regardait que 50 decimales d'une copie du moteur : il n'avait
pas vu que tout etait faux au-dela du premier bloc.

Lancement : python3 calculator/tests/test_chud_incremental.py
"""
import sys
import tempfile
from pathlib import Path

sys.argv = [sys.argv[0]]
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import calculate_pi as c  # noqa: E402  (se place dans calculator/)

_mpz = c._mpz


def reference(digits: int) -> str:
    """π par la scission binaire standard (P, Q, T), sans rien partager avec le moteur."""
    def bs(a, b):
        if b - a == 1:
            p = q = _mpz(1) if a == 0 else None
            if a:
                p = _mpz(6 * a - 5) * (2 * a - 1) * (6 * a - 1)
                q = _mpz(a) ** 3 * 10939058860032000
            t = p * (13591409 + 545140134 * a)
            return p, q, -t if a & 1 else t
        m = (a + b) // 2
        p1, q1, t1 = bs(a, m)
        p2, q2, t2 = bs(m, b)
        return p1 * p2, q1 * q2, q2 * t1 + p1 * t2

    _, q, t = bs(0, digits // 14 + 2)
    one = _mpz(10) ** (digits + 10)
    s = str(q * 426880 * c._isqrt(10005 * one * one) // t)[:-10]
    return f"{s[0]}.{s[1:]}"


def engine_with(blocks):
    e = c.ChudnovskyEngine.initial()
    for m in blocks:
        e.add_terms(m)
    return e


REF = reference(150_000)
assert REF[2:52] == "14159265358979323846264338327950288419716939937510"
assert REF[2 + 761:2 + 767] == "999999"  # point de Feynman

for blocks in ([600], [100, 200, 300], [7] * 100, [1] * 37 + [663], [3000, 1, 4000, 2999]):
    e = engine_with(blocks)
    d = e.estimate_digits()
    got = c.evaluate_pi(e, d)
    assert got == REF[:2 + d], f"blocs {blocks[:4]}… : divergence a la decimale " \
        f"{next(i for i, (x, y) in enumerate(zip(got, REF)) if x != y) - 1}"
    print(f"OK  blocs {str(blocks[:4])[:-1]}, …] n={e.n:>6}  {d:>7} decimales exactes")

# Reprise : un checkpoint v3 relu doit poursuivre a l'identique.
e = engine_with([5000])
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp) / "cp.json"
    with open(path, "w", encoding="utf-8") as f:
        c.json.dump(e.to_dict(), f)
    r = c.ChudnovskyEngine.from_checkpoint(path)
    assert (r.n, r.P, r.M, r.L) == (e.n, e.P, e.M, e.L)
    r.add_terms(5000)
    assert c.evaluate_pi(r, r.estimate_digits()) == REF[:2 + r.estimate_digits()]
    # Un checkpoint de l'ancien moteur doit etre refuse.
    path.write_text('{"version": 2, "n": 1, "P": 1, "M": 1, "L": 1, "digits_done": 1}')
    try:
        c.ChudnovskyEngine.from_checkpoint(path)
        raise AssertionError("checkpoint v2 accepte")
    except ValueError:
        pass
print("OK  checkpoint v3 relu et prolonge a l'identique, v2 refuse")

# La verification de palier detecte une valeur qui ne prolonge pas la precedente.
c.verify_pi(REF[:1000], REF[:500])
try:
    c.verify_pi(REF[:999] + "0", REF[:1000])
    raise AssertionError("palier incoherent accepte")
except ArithmeticError:
    pass
print("OK  verify_pi")
