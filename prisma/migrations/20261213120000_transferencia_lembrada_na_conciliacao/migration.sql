-- A conciliação lembra a outra conta da transferência (CX-7.8)
ALTER TABLE "conciliation_memories" ADD COLUMN "transferAccountId" TEXT;
